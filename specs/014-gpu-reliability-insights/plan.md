# Implementation Plan: GPU Reliability Insights

**Branch**: `014-gpu-reliability-insights` | **Date**: 2026-11-29 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/014-gpu-reliability-insights/spec.md`

## Summary

Detect a persistent Vast.ai `not running` lifecycle state from authoritative
`cur_state` with a dedicated 15-minute startup timer that is not reset by
changing status messages or transient poll failures. On expiry, release the
instance and use the existing bounded retry path, recording a normalized
machine outcome in the existing GPU reputation service. Reuse its six-hour
default quarantine and offer filtering.
Add a separately opted-in, content-free performance sample path sourced from
completed-run metrics, retain de-identified samples indefinitely, and expose
reliability and workload-matched throughput through operator-only portal views.

## Technical Context

**Language/Version**: TypeScript, Node.js 22; React for portal UI.

**Primary Dependencies**: Existing Fastify services, Zod schemas,
`@maia/contracts`, and the current SQL database abstraction supporting SQLite,
PostgreSQL, and MySQL.

**Storage**: Existing web `session_metrics` and account settings; existing
portal `gpu_machines` / `gpu_reports`; add a portal performance-sample table
with machine/config/time indexes. Clear legacy free-form GPU error fields
during migration; store only normalized failure categories for new outcomes.

**Testing**: Vitest unit, contract, and integration tests with recorded
Vast.ai fixtures and mock providers. No billable provider calls or live GPU
rentals.

**Target Platform**: The existing web-hosted MaiaLLM service and private portal.

**Project Type**: Multi-app web application with a provider adapter, shared
contracts, SQL-backed portal API, and operator UI.

**Performance Goals**: Do not add Vast.ai polling calls. Keep the existing
provider polling cadence and make at most one cached portal performance lookup
per normalized workload profile (four-second timeout, 60-second cache, never
one request per offer). Use indexed and bounded portal queries; only
performance groups with at least five valid samples from the last 30 days may
influence offer ranking.

**Constraints**: Only normalized Vast.ai lifecycle state (`cur_state`) may
start, reset, or expire the `not running` timer; container state
(`actual_status`) is not authoritative lifecycle evidence. The timer must not
be extended by provider-message churn or transient poll failures. Port metadata
alone is never failure evidence. Performance reporting is disabled until the
account owner opts in, is sent server-to-server using the existing
`MAIA_INTERNAL_TOKEN`, stores no account/session/install identifier or network
address, and retains those de-identified samples indefinitely as requested.
Provisioning must remain usable when the reputation or performance service is
unavailable.

**Scale/Scope**: Extend existing provisioning and GPU reputation behavior; add
one consent setting, one performance-ingestion contract, one operator insights
view with filters, and focused tests. No new provider, administrative role, or
runtime dependency.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Gate | Plan |
|---|---|---|
| I. Privacy and User-Controlled Data | Pass with explicit consent | Keep reliability records content-free; clear historical free-form errors; gate detailed performance samples behind a new default-off account setting; persist no identity or network address; disclose that revocation is prospective because samples are unlinked. |
| II. Cost Transparency and Spend Safety | Pass | Use the current estimate, attempt limit, cancellation, budget, and teardown path; no retry may bypass confirmation or create an unbounded rental. |
| III. Contract-First Provider Isolation | Pass | Extend the Vast.ai status adapter and versioned/shared schemas; mirror the standalone portal schema and enforce parity with contract tests. |
| IV. Test-First for Critical Paths | Pass | Add failing fixture-based timeout, retry, release, data-allowlist, and admin-access tests before implementation; do not use live GPU rentals in CI. |
| V. Web Delivery as the Only Distribution | Pass | Keep consent, reporting, storage, and portal UI in the existing web services; no local proxy or desktop-only dependency. |
| VI. Supply-Chain Integrity and Immutable Releases | Pass | No dependency or deployment changes are planned; existing protected build and release gates remain in force. |

**Pre-research gate**: PASS. No constitution exception is required.

## Project Structure

### Documentation (this feature)

```text
specs/014-gpu-reliability-insights/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/gpu-insights.md
└── tasks.md             # Created later by /speckit-tasks
```

### Source Code (repository root)

```text
apps/web/src/main/services/providers/vastai/compute-provider.ts
apps/web/src/main/services/sessions/orchestrator.ts
apps/web/src/main/services/gpu/reputation.ts
apps/web/src/main/services/settings/store.ts
apps/web/src/main/storage/migrations/
packages/contracts/src/
apps/portal/src/reputation-contract.ts
apps/portal/src/db/migrations/
apps/portal/src/repositories/
apps/portal/src/services/
apps/portal/src/admin-routes.ts
apps/portal/ui/src/App.jsx
apps/web/tests/{unit,contract,integration}/
apps/portal/tests/{unit,contract,integration}/
```

**Structure Decision**: Keep provider lifecycle and per-account opt-in in
`apps/web`; keep shared wire schemas under `packages/contracts`; keep the
standalone portal's mirrored validation, persistence, aggregates, and
operator-only routes in `apps/portal`. Render the private insights view in the
existing portal UI. Do not mix the GPU-specific measurements into
`usage_samples`, whose records retain installation IDs and observed addresses.

## Phase 0: Research

See [research.md](./research.md). Existing service behavior and contracts
resolve the technical choices; the mapping from the Vast.ai dashboard label to
provider payload fields is covered by recorded-fixture tests rather than a live
API call.

## Phase 1: Design

- [Data model](./data-model.md): existing machine reputation and new opt-in
  performance samples.
- [Contracts](./contracts/gpu-insights.md): provider-report extensions,
  performance ingestion/ranking, and private admin APIs.
- [Quickstart](./quickstart.md): focused fixture, privacy, authorization, and
  end-to-end validation.

**Post-design gate**: PASS. The design isolates the new measurement data from
address-bearing usage telemetry, preserves cost and teardown controls, and
restricts detailed portal insights to existing operators. No exception is
required.

## Complexity Tracking

No constitution violations or additional projects are proposed; no complexity
exception is required.
