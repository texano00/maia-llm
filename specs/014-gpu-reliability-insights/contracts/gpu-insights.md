# GPU Insights Contracts

These are additions to the existing provider, reputation, and portal
boundaries. Detailed schema declarations live in `packages/contracts` and a
strict server-side mirror in `apps/portal`; contract tests keep the mirrors
aligned.

## 1. Provisioning outcome report

**Existing route**: `POST /v1/gpus/:machineId/reports`

Extend the request with optional `failureReason` and `elapsedMs` fields:

```json
{
  "outcome": "failure",
  "gpuName": "RTX 3090",
  "offerId": 12345,
  "failureReason": "not_running_timeout",
  "elapsedMs": 900000
}
```

`failureReason` is a closed enum and `elapsedMs` is a nonnegative integer.
Success reports omit both fields. New clients MUST NOT send free-form errors.
For rolling-deployment compatibility, the server may accept the legacy `error`
key from older clients, but MUST discard it without persisting or logging it.
Migration clears existing free-form error values. Any legacy `error` or
`lastError` fields returned for compatibility MUST be `null`; the response and
existing best-effort/fail-open client behavior otherwise remain unchanged.

## 2. Performance sample ingestion

**New route**: `POST /api/v0/gpu-performance`

The caller submits only after the account owner has explicitly enabled
performance contribution and a completed run has reliable metrics.

```json
{
  "machineId": 63158824,
  "gpuName": "RTX 3090",
  "modelType": "text",
  "parameterBand": "8-14B",
  "runtime": "llamacpp",
  "quantizationBand": "q4",
  "contextBand": "8-32k",
  "outputTokens": 12000,
  "generationMs": 60000,
  "occurredAt": "2026-11-29T12:15:00.000Z"
}
```

The strict request allowlist has no account, installation, session, conversation,
raw model ID, prompt/response, credential, or network-address field. The portal
validates and stores the normalized dimensions plus derived
`tokensPerMinute = outputTokens * 60000 / generationMs`. Invalid or missing
measurements are rejected rather than recorded as zero. The server MUST NOT log
request bodies or persist the caller's source address with these records. The
server-side product client must send the existing `x-maia-internal` service
header. The portal rejects requests without a valid service token; the token is
never included in the request body or stored with a sample.

`modelType` is one of `text`, `text-to-image`, `image-to-text`, or
`image-to-image`; `parameterBand` is one of `unknown`, `0-7B`, `8-14B`,
`15-30B`, `31-70B`, or `>70B`; `runtime` is `vllm` or `llamacpp`;
`quantizationBand` is one of `unknown`, `q2`, `q3`, `q4`, `q5`, `q6`, `q8`,
`f16`, or `other`; and `contextBand` is one of `unknown`, `<=8k`, `8-32k`,
`32-128k`, or `>128k`. `gpuName` is limited to 120 characters.

Successful ingestion returns `202 Accepted`. The client treats ingestion as
best-effort; failure does not alter model serving or provisioning.

## 3. Workload performance lookup for offer ranking

**New read route**: `GET /v1/gpu-performance`

Query dimensions identify the normalized workload being provisioned, for
example `modelType`, `parameterBand`, `runtime`, `quantizationBand`, and
`contextBand`. The response contains only machine/GPU characteristics,
`medianTokensPerMinute`, `sampleCount`, `lastObservedAt`, and
`rankingEligible`. `rankingEligible` is true only with at least five valid
samples in the previous 30 days.

The Vast.ai adapter requests or consumes this summary only after applying hard
compatibility, hardware, price, and budget filters. If the route is unavailable,
stale, or malformed, the client logs a sanitized warning and preserves existing
offer ordering. Throughput cannot override hard constraints or the
quarantine exclusion. The client makes at most one batched request per
normalized workload profile, reuses it for 60 seconds, and applies a
four-second timeout; it never queries once per offer.

## 4. Private operator insights

**New route**: `GET /admin-api/gpu-insights`

Requires existing operator authentication. Supports bounded filters for
machine, time window, and normalized workload dimensions. The response contains
machine status, effective quarantine, recent normalized outcome categories and
elapsed times, and performance summaries with sample counts and recency. It
never includes raw error text or personal/session/network data.

**New route**: `POST /admin-api/gpu-insights/machines/:machineId/clear-quarantine`

Requires existing operator authentication. Clears an incorrect unstable
verdict using the existing GPU reputation service and records the action in the
existing admin audit mechanism. No public client can clear quarantine through
this route.

Non-operators receive the standard authorization denial without machine
existence or sample details.

## 5. Offer selection behavior

1. Apply all existing hard filters and spending limits.
2. Exclude machines with an active unstable/quarantine verdict.
3. Prefer stronger existing reliability evidence among eligible comparable
   offers.
4. Use workload-matched median throughput only when
   `rankingEligible=true`.
5. Treat missing, stale, sparse, or unavailable history as neutral.

This order preserves existing safety and port-readiness behavior.
