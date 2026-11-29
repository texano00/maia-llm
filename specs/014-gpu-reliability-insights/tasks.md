# Tasks: GPU Reliability Insights

**Input**: Design documents from `/specs/014-gpu-reliability-insights/`

**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md),
[research.md](./research.md), [data-model.md](./data-model.md),
[contracts/](./contracts/), and [quickstart.md](./quickstart.md)

**Testing**: Tests are included because session lifecycle, teardown, telemetry
allowlisting, and authorization are constitution-critical paths. Write each
story's tests before its implementation and verify that they fail for the
expected reason.

**Organization**: Tasks are grouped by user story so reliability recovery,
offer ranking, performance contribution, and operator insights can be
implemented and validated incrementally.

## Phase 1: Setup

**Purpose**: Confirm existing monorepo and test infrastructure.

No project initialization, dependency, or lint configuration changes are
required. The repository already has the web and portal applications, shared
contracts, SQL migrations, and Vitest suites.

## Phase 2: Foundational Contracts

**Purpose**: Establish strict cross-service types and privacy allowlists used by
all user stories.

- [X] T001 Add GPU insights contract parity and strict-key tests in `apps/portal/tests/contract/gpu-insights-allowlist.test.ts` for `packages/contracts/src/gpu-insights.ts`, `packages/contracts/src/reputation.ts`, `apps/portal/src/gpu-insights-contract.ts`, and `apps/portal/src/reputation-contract.ts`; assert unknown identity/content/address keys are rejected.
- [X] T002 Add shared GPU insight schemas and types in `packages/contracts/src/gpu-insights.ts` and export them from `packages/contracts/src/index.ts`; define failure reasons `not_running_timeout`, `instance_terminal`, `container_start`, `no_progress`, and `other_startup_failure`; require a closed `failureReason` enum on failures, null `failureReason` and `elapsedMs` on successes, and nullable/nonnegative `elapsedMs` on failures; define sample `modelType` as `text`, `text-to-image`, `image-to-text`, or `image-to-image`, `parameterBand` as `unknown`, `0-7B`, `8-14B`, `15-30B`, `31-70B`, or `>70B`, `runtime` as `vllm` or `llamacpp`, `quantizationBand` as `unknown`, `q2`, `q3`, `q4`, `q5`, `q6`, `q8`, `f16`, or `other`, and `contextBand` as `unknown`, `<=8k`, `8-32k`, `32-128k`, or `>128k`; require positive integer `machineId`, `outputTokens`, and `generationMs`, `gpuName` maximum 120 characters, positive finite derived `tokensPerMinute = outputTokens * 60000 / generationMs`, ISO `occurredAt`, and strict rejection of additional sample keys.
- [X] T003 Mirror the GPU insights schemas in `apps/portal/src/gpu-insights-contract.ts` and make `apps/portal/tests/contract/gpu-insights-allowlist.test.ts` pass without weakening the shared schema constraints.

**Checkpoint**: Shared and portal wire contracts reject unapproved data and
agree on their field allowlists.

---

## Phase 3: User Story 1 - A stalled GPU is replaced automatically (Priority: P1) 🎯 MVP

**Goal**: Fail a persistently non-running Vast.ai instance after the existing
startup grace period, release it, and continue through the existing bounded
retry flow without mistaking missing port metadata or container-status
disagreement for lifecycle failure.

**Independent Test**: With recorded provider responses and a fake clock, keep
`cur_state` at `not running` beyond 15 minutes while changing `status_msg`.
Verify release and a retry on another machine within the existing attempt
limit. Verify that `actual_status=not running` with `cur_state=running`, a
transient poll failure, or a missing port mapping does not trigger this
lifecycle timeout.

### Tests for User Story 1

- [X] T004 [P] [US1] Extend `apps/web/tests/unit/startup-unknown-status.test.ts` with fake-clock cases for `cur_state=not running`, status-message churn, transient poll failures, `cur_state` becoming active, missing `cur_state`, and conflicting `actual_status`/`cur_state`; assert only authoritative lifecycle state controls the new timer.
- [X] T005 [P] [US1] Extend `apps/web/tests/unit/provisioning-failure-report.test.ts` to assert a `not_running_timeout` is reported to shared reputation before retry, the instance is released, the machine is excluded from that run, the existing retry limit is used, and cancellation or a spend-cap stop prevents another rental.
- [X] T006 [P] [US1] Add migration and report-persistence cases in `apps/portal/tests/unit/gpu-reliability-migration.test.ts` and `apps/portal/tests/unit/reputation.test.ts`; assert old `gpu_reports.error` and `gpu_machines.last_error` values are cleared and normalized failure metadata is retained.

### Implementation for User Story 1

- [X] T007 [US1] Add a lifecycle-specific `cur_state` normalizer and monotonic `not running` timer in `apps/web/src/main/services/providers/vastai/compute-provider.ts`; use the existing 15-minute no-container-start threshold, ignore `status_msg` changes and transient poll failures when measuring it, clear it only on an authoritative active lifecycle state, and preserve inference readiness and missing-port behavior.
- [X] T008 [US1] Propagate the normalized timeout reason and elapsed milliseconds through `apps/web/src/main/services/sessions/orchestrator.ts`, `apps/web/src/main/services/gpu/reputation.ts`, and `packages/contracts/src/reputation.ts`; report `not_running_timeout` to shared reputation before the same-run retry so the six-hour quarantine applies, keep existing retry/teardown/cancellation/spend-limit/failed-machine behavior, and do not send free-form errors to shared reputation.
- [X] T009 [US1] Extend portal GPU report persistence in `apps/portal/src/db/migrations/006-gpu-reliability.ts`, `apps/portal/src/db/migrations/index.ts`, `apps/portal/src/repositories/gpu-reputation.ts`, and `apps/portal/src/services/gpu-reputation-service.ts`; persist only the closed failure reasons `not_running_timeout`, `instance_terminal`, `container_start`, `no_progress`, or `other_startup_failure`, with nullable/nonnegative `elapsed_ms`, clear legacy free-form error values, leave success reason/elapsed values null, and keep any compatibility `last_error`/`error` response fields null.
- [X] T010 [US1] Update `apps/portal/src/reputation-contract.ts` and `apps/portal/src/reputation.ts` to accept normalized report fields, discard legacy request `error` values without persisting or logging them, and return only null compatibility `error`/`lastError` fields rather than free-form startup text.

**Checkpoint**: The stalled-instance scenario releases and retries correctly;
verified serving, user cancellation, cost limits, and missing-port behavior
remain unchanged.

---

## Phase 4: User Story 2 - Provisioning favors reliable machines (Priority: P1)

**Goal**: Preserve quarantine and reliability-based offer ranking, and allow
workload-matched, sufficiently supported throughput evidence to improve
preference without overriding hard constraints.

**Independent Test**: Seed eligible offers with good, unknown, and quarantined
machine history plus workload-group performance samples. Verify hard filters
run first, quarantined machines are excluded, stronger reliability is preferred,
and only groups with at least five valid samples in the previous 30 days affect
ranking. Missing or unavailable reputation/performance data remains neutral.

### Tests for User Story 2

- [X] T011 [P] [US2] Add aggregate-service tests in `apps/portal/tests/unit/gpu-performance-service.test.ts` for workload-dimension grouping, median tokens per minute, sample counts, recency, sparse samples, stale samples, and the five-sample/30-day ranking threshold.
- [X] T012 [P] [US2] Add offer-selection tests in `apps/web/tests/unit/gpu-reliability-ranking.test.ts` for hard constraints before ranking, active quarantine exclusion, reliability preference, comparable-throughput preference, and fail-open behavior when the performance lookup is missing or fails.

### Implementation for User Story 2

- [X] T013 [US2] Add the `gpu_performance_samples` table and indexes in `apps/portal/src/db/migrations/007-gpu-performance.ts`, register it in `apps/portal/src/db/migrations/index.ts`, and implement/wire `GpuPerformanceRepository` in `apps/portal/src/repositories/gpu-performance.ts` and `apps/portal/src/context.ts`; enforce positive integer `machine_id`, `output_tokens`, and `generation_ms`, `gpu_name` maximum 120 characters, `model_type` in `text`, `text-to-image`, `image-to-text`, or `image-to-image`, `parameter_band` in `unknown`, `0-7B`, `8-14B`, `15-30B`, `31-70B`, or `>70B`, `runtime` in `vllm` or `llamacpp`, `quantization_band` in `unknown`, `q2`, `q3`, `q4`, `q5`, `q6`, `q8`, `f16`, or `other`, `context_band` in `unknown`, `<=8k`, `8-32k`, `32-128k`, or `>128k`, positive finite `tokens_per_minute`, and no account/install/session/address columns.
- [X] T014 [US2] Implement workload-group persistence and summaries in `apps/portal/src/repositories/gpu-performance.ts` and `apps/portal/src/services/gpu-performance-service.ts`; compute the median from stored positive finite rates and set `rankingEligible` only for at least five valid samples in the previous 30 days.
- [X] T015 [US2] Add `GET /v1/gpu-performance` in `apps/portal/src/gpu-performance-routes.ts` and register it in `apps/portal/src/server.ts`; accept only normalized workload filters and return machine/GPU, median, count, recency, and `rankingEligible`, with no account/session or raw model identifiers.
- [X] T016 [P] [US2] Add a workload-profile lookup client in `apps/web/src/main/services/gpu/performance.ts` with the existing four-second timeout and 60-second cache; make one batched request per normalized workload profile, validate the response, and treat unavailable or malformed data as neutral.
- [X] T017 [US2] Integrate workload performance into offer ordering in `apps/web/src/main/services/providers/vastai/compute-provider.ts` after hardware, compatibility, price, budget, and quarantine filters; use only `rankingEligible` summaries and never let throughput override hard constraints.

**Checkpoint**: Reliability and qualifying throughput evidence improve offer
preference while unknown, sparse, stale, or unavailable history remains neutral.

---

## Phase 5: User Story 3 - The service learns comparable generation speed (Priority: P2)

**Goal**: Let the account owner explicitly contribute normalized,
content-free performance samples from completed generations and retain those
de-identified samples indefinitely.

**Independent Test**: With contribution disabled, complete a valid run and
verify no sample is sent. Enable contribution and verify a valid normalized
sample is sent through the authenticated server-to-server route, contains no
identity/content/address fields, and computes the expected tokens-per-minute
value. Invalid or incomplete metrics are omitted.

### Tests for User Story 3

- [X] T018 [P] [US3] Add preference and sample-builder tests in `apps/web/tests/unit/gpu-performance-reporting.test.ts` for default-off consent, opt-out, completed runs only, missing/zero metrics, normalized dimensions, and absence of account/session/install identifiers.
- [X] T019 [P] [US3] Add ingestion tests in `apps/portal/tests/integration/gpu-performance-ingest.test.ts` for valid `x-maia-internal` authentication, missing/invalid token rejection, strict schema rejection, no source-address persistence, and indefinite sample availability.

### Implementation for User Story 3

- [X] T020 [US3] Add `gpuPerformanceContribution` to `appSettingsSchema` in `packages/contracts/src/ipc.ts` and `defaultAppSettings` in `apps/web/src/main/services/settings/store.ts` with the exact rule “Defaults to `false`; only an explicit account-owner action enables it”; keep the setting available in normal account settings rather than developer-only settings.
- [X] T021 [US3] Add the explicit performance-contribution control and privacy/retention explanation in `apps/web/src/renderer/features/settings/SettingsPage.tsx`; explain that disabling it stops future samples and that prior unlinked samples remain retained.
- [X] T022 [US3] Implement normalized performance sample construction in `apps/web/src/main/services/gpu/performance.ts`; accept only a reliable positive integer output-token count and positive integer generation duration, map model type to `text`, `text-to-image`, `image-to-text`, or `image-to-image`, parameter size to `unknown`, `0-7B`, `8-14B`, `15-30B`, `31-70B`, or `>70B`, runtime to `vllm` or `llamacpp`, quantization to `unknown`, `q2`, `q3`, `q4`, `q5`, `q6`, `q8`, `f16`, or `other`, and context to `unknown`, `<=8k`, `8-32k`, `32-128k`, or `>128k`; omit raw model IDs and session/account identifiers.
- [X] T023 [US3] Submit samples only for opted-in completed runs from `apps/web/src/main/services/sessions/orchestrator.ts` using the server-side performance client in `apps/web/src/main/services/gpu/performance.ts`; send `x-maia-internal` from the existing server secret, never expose it to renderer code, and keep submission best-effort so it cannot change serving or provisioning.
- [X] T024 [US3] Add authenticated `POST /api/v0/gpu-performance` in `apps/portal/src/gpu-performance-routes.ts` and register it in `apps/portal/src/server.ts`; validate `x-maia-internal` against `ServerConfig.internalToken`, reject missing/invalid service authentication, validate the strict sample schema, store only normalized fields and derived `tokensPerMinute`, and never log request bodies or store source addresses.

**Checkpoint**: Consent gates only cross-run performance contribution;
provisioning continues when consent is off or ingestion is unavailable.

---

## Phase 6: User Story 4 - An operator reviews GPU insights in the private portal (Priority: P2)

**Goal**: Give authenticated operators a privacy-safe view of machine history,
quarantine, and performance summaries, with a controlled action to clear an
incorrect quarantine.

**Independent Test**: Seed reliability and performance records, sign in as an
operator, and verify filters, status, normalized failure reasons, recency, and
sample counts. Verify an operator can clear quarantine and a non-operator is
denied without machine-specific data.

### Tests for User Story 4

- [X] T025 [P] [US4] Add admin API tests in `apps/portal/tests/contract/gpu-insights-admin.test.ts` for operator-only access, query validation, clear-quarantine authorization/audit, and responses excluding raw errors and account/session/install/address fields.
- [X] T026 [P] [US4] Add portal UI tests in `apps/portal/tests/integration/gpu-insights-admin-ui.test.ts` for the GPU insights tab, workload filters, empty/sparse-data states, machine history, and operator quarantine clearing.

### Implementation for User Story 4

- [X] T027 [US4] Implement the privacy-safe admin projection in `apps/portal/src/services/gpu-insights-service.ts`; combine machine profiles, recent normalized outcomes, effective quarantine, and workload summaries while excluding legacy error text and all account/session/install/conversation/address data.
- [X] T028 [US4] Add `GET /admin-api/gpu-insights` and `POST /admin-api/gpu-insights/machines/:machineId/clear-quarantine` to `apps/portal/src/admin-routes.ts`; wire dependencies in `apps/portal/src/server.ts`, require existing operator authorization, bound filters, clear status through `GpuReputationService`, and record the action through the existing admin audit mechanism.
- [X] T029 [US4] Add GPU insights request helpers in `apps/portal/ui/src/api.js` and add a responsive operator-only GPU insights tab/view in `apps/portal/ui/src/App.jsx` and `apps/portal/ui/src/styles.css`; display normalized outcome reasons, effective quarantine, workload dimensions, median tokens per minute, sample count, recency, and clear no-data/sparse-data states.

**Checkpoint**: Operators can review and manage GPU evidence in the private
portal; unauthorized requests reveal no machine or sample details.

---

## Phase 7: Polish and Cross-Cutting Validation

**Purpose**: Validate the complete feature against its design and preserve
existing startup, privacy, and cost-safety behavior.

- [X] T030 Run the focused provider, contract, integration, typecheck, build, and admin-build commands in `specs/014-gpu-reliability-insights/quickstart.md`; resolve failures and verify no live GPU or billable provider calls are used.

---

## Dependencies and Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No work required; repository infrastructure already
  exists.
- **Foundational contracts (Phase 2)**: T001 precedes T002; T002 precedes T003.
  Complete before story work.
- **US1 (Phase 3)**: Depends on Phase 2. Its report/migration work establishes
  the normalized failure history used by US2.
- **US2 (Phase 4)**: Depends on US1 outcome reporting and Phase 2 contracts.
  Adds machine/workload aggregates and safe offer ranking.
- **US3 (Phase 5)**: Depends on the storage/repository from US2 and the
  normalized schemas from Phase 2.
- **US4 (Phase 6)**: Depends on reliability data from US1 and summaries/sample
  ingestion from US2 and US3.
- **Polish (Phase 7)**: Depends on all four user stories.

### User Story Dependencies

- **US1 (P1)**: Independent after Phase 2; recommended MVP.
- **US2 (P1)**: Follows US1 for persisted failure outcomes; reliability ranking
  is independently usable, with throughput ranking available from seeded or
  contributed samples.
- **US3 (P2)**: Depends on US2's performance-sample storage and summary
  repository; provides real consented samples for ranking.
- **US4 (P2)**: Depends on US1-US3 data paths; it is the operator presentation
  and management layer.

### Parallel Opportunities

- T001 is independently executable before shared schema implementation.
- US1 tests T004, T005, and T006 can be written in parallel; after they fail,
  provider timer work (T007) and portal persistence/migration work (T009) touch
  separate files and can proceed in parallel.
- US2 tests T011 and T012 can be written in parallel. Portal storage and
  aggregation (T013-T015) can proceed alongside the web lookup client (T016);
  offer ordering (T017) follows both.
- US3 tests T018 and T019 can be written in parallel. The settings schema
  (T020) and portal ingestion route (T024) can proceed in parallel; the UI
  control (T021) follows T020, and sample construction/orchestration (T022-T023)
  follow the setting and client.
- US4 tests T025 and T026 can be written in parallel; admin service/routes and
  UI work can proceed in parallel after the response contract is agreed.

### Parallel Example: User Story 1

```text
Task: T004 Extend provider lifecycle timeout tests in apps/web/tests/unit/startup-unknown-status.test.ts
Task: T005 Extend retry and release tests in apps/web/tests/unit/provisioning-failure-report.test.ts
Task: T006 Add portal migration/report tests in apps/portal/tests/unit/
```

### Parallel Example: User Story 3

```text
Task: T018 Add consent and sample-builder tests in apps/web/tests/unit/gpu-performance-reporting.test.ts
Task: T019 Add authenticated ingestion tests in apps/portal/tests/integration/gpu-performance-ingest.test.ts
```

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete Phase 2 shared contracts.
2. Complete US1 tests before implementation.
3. Implement lifecycle-specific timeout, retry propagation, and normalized
   reputation storage.
4. Validate release, retry limit, cancellation, spend cap, and port-metadata
   independence using recorded fixtures.
5. Stop for review; do not make a live GPU rental part of CI.

### Incremental Delivery

1. Deliver US1 to stop billing stalled instances and replace them safely.
2. Deliver US2 to prefer reliable machines and use qualifying existing
   workload samples.
3. Deliver US3 to collect new performance evidence only after explicit consent.
4. Deliver US4 to expose evidence and quarantine controls to operators.
5. Run the full quickstart validation after all selected stories.

## Notes

- Every task uses the required checkbox, sequential ID, optional `[P]`, story
  label for story phases, and concrete repository path.
- Tests precede implementation within each story because the relevant paths are
  constitution-critical.
- [P] means files are distinct and the task has no unfinished prerequisite.
- No live Vast.ai requests, GPU rentals, user data, or credentials belong in CI.
