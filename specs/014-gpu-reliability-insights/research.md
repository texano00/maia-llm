# Research: GPU Reliability Insights

## Provider lifecycle and startup deadline

**Decision**: Add a lifecycle-specific normalizer using Vast.ai's `cur_state`,
which the provider adapter identifies as the lifecycle field. Do not use
`actual_status` alone to start, reset, or expire the `not running` timer:
`actual_status` describes container state and can disagree with lifecycle
state. Start a dedicated monotonic timer when normalized `cur_state` becomes
`not_running`; fail only while that explicit lifecycle state is still present
after the existing 15-minute no-container-start threshold. Do not reset this
timer when `status_msg` changes or a single status poll fails. Clear it when
`cur_state` authoritatively reports an active lifecycle state. Keep missing
port mappings independent from this timer.

**Rationale**: The current startup monitor treats a change in either status or
provider message as progress and refreshes the general no-progress clock. A
changing message can therefore keep a persistently non-running instance alive
past the intended deadline. The separate state timer fixes that root cause
without changing user-facing progress reporting, model-load waits, or the
verified-serving probe.

**Alternatives considered**:

- Reuse the general progress clock: rejected because message churn can extend
  it indefinitely.
- Treat missing port metadata as failure: rejected because a model can be
  reachable via a provider-assigned public port even when the mapping metadata
  is absent.
- Immediately fail on the first `not running` response: rejected because
  provider status may be transient during startup.

**Evidence and validation**: `compute-provider.ts` currently has a generic
`instanceStatus()` that prefers `actual_status`, falls back to `cur_state`, and
has a 15-minute default no-container-start threshold. Its source comment
distinguishes `actual_status` (container state) from `cur_state` (lifecycle
state), so the explicit lifecycle timeout needs its own normalizer. The user's
dashboard screenshot does not establish which raw API field supplied the
displayed label. Fixture tests must cover `cur_state=not running`, conflicting
`actual_status`/`cur_state`, message changes, temporary poll failures, and
transition to `running`. No live provider request is needed.

## Retry and machine reputation

**Decision**: Send a normalized failure category and elapsed startup duration
through the existing outcome-reporting path. Reuse the orchestrator's bounded
retry, teardown, per-run failed-machine exclusion, and the portal's existing
six-hour default unstable-machine quarantine. Keep reputation reads
best-effort: unavailable or stale reputation must not block provisioning.
Offer hard constraints remain ahead of reputation and throughput ranking.

The `not_running_timeout` outcome must be reported before a same-run retry even
though that timeout remains retryable; otherwise the existing quarantine would
not protect later runs. Do not turn model-specific or unrelated retryable
failures into machine reputation failures.

**Rationale**: The repository already has a machine-keyed reputation service,
append-only reports, a cached web client, and selection logic that excludes
unstable hosts. Reusing these paths avoids a second blacklist or retry system.

**Privacy decision**: Stop sending and persisting free-form startup errors in
shared GPU reputation. Persist a bounded reason category and elapsed time
instead. Clear historical `gpu_reports.error` and `gpu_machines.last_error`
values during migration, and do not expose legacy error text in the insights
projection.

**Alternatives considered**:

- Add a separate quarantine service or duration: rejected because the current
  service already provides a configurable six-hour unstable verdict.
- Keep error strings for operator convenience: rejected because arbitrary
  provider/container error text is not a safe cross-run telemetry field.

## Performance data and consent

**Decision**: Derive tokens per minute from the existing per-run
`output_tokens` and `generation_ms` metrics as
`output_tokens * 60000 / generation_ms`. Send a strict, bounded sample only
when the account owner has enabled a new default-off performance-contribution
setting. Store the sample in a new GPU performance table, not in
`usage_samples`, which contains installation identifiers and observed
addresses. Require the existing `MAIA_INTERNAL_TOKEN` service-to-service
authorization for new performance submissions; the call runs in the server
process and no caller identity is stored. Do not include an account ID,
installation ID, session ID, exact model identifier, or network address in the
sample or stored record.

Use normalized dimensions only: model type and size band, runtime, bounded
configuration bands, GPU characteristics, machine ID, measurements, and
observation time. Retain the de-identified raw samples and aggregates
indefinitely, as selected by the user. Revoking consent prevents future samples;
the existing anonymous records cannot be attributed to an account for
individual deletion.

**Rationale**: `session_metrics` already stores the count and duration needed
for an output-throughput measurement. Separating this data from
`usage_samples` preserves the new data's stricter no-identifier/no-address
requirement. For this server-side caller, the existing `MAIA_INTERNAL_TOKEN`
service authorization limits anonymous sample injection; it is never sent to
renderer code or persisted with samples.
Normalized bands avoid retaining arbitrary model identifiers and configuration
strings.

**Ranking rule**: Only use workload-matched performance measurements when at
least five valid samples were observed within the previous 30 days. Use the
median tokens-per-minute summary; show sparse and stale data to operators, but
do not use it to rank offers. Reuse the GPU reputation client's 60-second cache
and four-second request timeout for at most one batched performance lookup per
normalized workload profile, never one request per offer.

**Alternatives considered**:

- Add GPU/configuration fields to general usage samples: rejected because that
  table stores installation identifiers and observed addresses.
- Rank on any observed sample: rejected because a single run is not sufficient
  evidence for a reliable comparison.
- Retain only a rolling 30-day window: rejected because the requested service
  should preserve long-term learning and the user selected indefinite retention.

## Private portal

**Decision**: Add operator-only admin routes and a view in the existing portal
UI. Return a bounded, privacy-safe projection containing machine reliability,
normalized outcome reasons, quarantine state, median throughput, sample count,
and recency. Provide filters for workload dimensions and a controlled operator
action to clear an incorrect quarantine.

**Rationale**: Existing portal admin routes use the established operator
authorization service, while the existing GPU reputation API is a separate
public operational API. Admin insight payloads must not reuse unrestricted
machine APIs or return raw error text.

**Alternatives considered**:

- Add a new administrative role or separate portal: rejected because existing
  operator authorization and portal UI are sufficient.
- Return raw per-run model/session context for debugging: rejected because the
  insight view is explicitly detached from user and conversation identity.
