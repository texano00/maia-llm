---

description: "Implementation tasks for Vast.ai Port Discovery"

---

# Tasks: Vast.ai Port Discovery

**Input**: Design documents from `specs/013-vast-port-discovery/`

**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)

**Tests**: Fixture-based tests are included because the plan and project constitution require test-first coverage for the provisioning lifecycle. No live GPU rentals are used.

**Organization**: Tasks are grouped by user story to enable independent implementation and testing of each story.

## Phase 1: Setup

**Purpose**: Project initialization and basic structure.

No setup tasks are needed; the existing npm workspace, Vitest configuration, and provider test fixtures are used.

## Phase 2: Foundational

**Purpose**: Shared infrastructure required before user-story implementation.

No new foundational infrastructure is required. Existing endpoint resolution, inference verification, and test injection points are reused.

---

## Phase 3: User Story 1 - Keep a reachable model running (Priority: P1) 🎯 MVP

**Goal**: Accept and verify a healthy endpoint when Vast.ai reports its provider-assigned public port after the former missing-port timeout.

**Independent Test**: A recorded instance remains running without a port mapping for longer than 90 seconds, then reports a public host-port mapping. A valid inference response through that mapped public port makes the run ready, and the endpoint resolver returns the same host and port without releasing or retrying the instance.

### Tests for User Story 1

> **Write the regression test first and confirm it fails before implementation.**

- [X] T001 [P] [US1] Replace the immediate missing-port failure test in `apps/web/tests/unit/vastai-vllm.test.ts` with a delayed-mapping regression: keep the instance running without a mapping for longer than the old `missingPortTimeoutMs`, then return the service mapping with public `HostPort` 61490; have injected inference succeed only at that host and port, and assert startup reaches `serving` and `resolveEndpoint` returns the exact public endpoint.

### Implementation for User Story 1

- [X] T002 [US1] Update `waitUntilReady` in `apps/web/src/main/services/providers/vastai/compute-provider.ts` so an absent service-port mapping does not trigger the 90-second `port_not_published` rejection; remove the obsolete `missingPortTimeoutMs` option/timer, keep polling until the mapping appears or an existing fatal, instance-gone, or no-progress condition occurs, then verify inference through the provider-assigned `HostPort` before reporting `serving`.

**Checkpoint**: A delayed provider mapping no longer releases a model that can answer inference at its actual public endpoint.

---

## Phase 4: User Story 2 - Distinguish an unavailable endpoint from a missing mapping (Priority: P2)

**Goal**: Keep unresolved mapping data distinct from a confirmed model or machine failure, while preserving boot progress, fatal-error handling, and clear diagnostics.

**Independent Test**: With no mapping reported, recorded boot-log progress keeps the run in provisioning beyond the former timeout. A confirmed fatal log or disappeared instance still follows its existing named terminal path; diagnostics do not claim the host failed to publish a port based only on missing metadata.

### Tests for User Story 2

> **Write these regression tests before the User Story 2 implementation.**

- [X] T003 [P] [US2] Add missing-mapping progress and terminal-evidence tests in `apps/web/tests/unit/vastai-vllm.test.ts`: advance an injected clock past the old missing-port timeout while logs show progress, assert progress is reported and no `port_not_published` rejection occurs, then confirm fatal log evidence still ends with its actual release reason.
- [X] T004 [P] [US2] Update `apps/web/tests/unit/silent-server.test.ts` to assert that a listening log plus absent mapping produces an unresolved-endpoint message, not an unsupported claim that the host failed to publish port 8000 or that the GPU was released.

### Implementation for User Story 2

- [X] T005 [US2] Update the missing-mapping path and `describeSilentServer` in `apps/web/src/main/services/providers/vastai/compute-provider.ts` to continue collecting boot-log progress and fatal evidence while waiting and report the endpoint as unverified when appropriate; preserve confirmed instance-gone and no-progress behavior without changing spending-cap or user-stop handling.
- [X] T006 [P] [US2] Align the previous readiness design with the new rule in `specs/011-mobile-ux-provisioning-readiness/contracts/readiness.md`, `specs/011-mobile-ux-provisioning-readiness/data-model.md`, and `specs/011-mobile-ux-provisioning-readiness/tasks.md`: missing or delayed mapping metadata alone remains waiting and is not the `port_not_published` release condition.

**Checkpoint**: Missing mapping metadata is not reported as a proven outage, while genuine fatal and terminal conditions remain actionable.

---

## Phase 5: Polish & Cross-Cutting Concerns

**Purpose**: Validate the complete change and the documented scenarios.

- [X] T007 Run the focused provider and diagnostic suites from `specs/013-vast-port-discovery/quickstart.md` (`npx vitest run apps/web/tests/unit/vastai-vllm.test.ts apps/web/tests/unit/silent-server.test.ts`) and run `npm run typecheck` from the repository root; resolve any failures in the changed files.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No additional work; the current workspace and test harness are already initialized.
- **Foundational (Phase 2)**: No new prerequisites; existing provider and session boundaries are reused.
- **User Stories (Phase 3+)**: User Story 1 precedes User Story 2 because both refine the same provider wait loop.
- **Polish (Phase 5)**: Depends on the desired user stories being complete.

### User Story Dependencies

- **User Story 1 (P1)**: Independent MVP; T001 must fail before T002 is implemented.
- **User Story 2 (P2)**: Builds on the non-terminal wait behavior from User Story 1. T003 and T004 are independent test files and can be authored in parallel; T005 follows both. T006 is a documentation-only alignment task and can run in parallel with T005.

### Parallel Opportunities

- T001 and T004 touch separate test files and can be prepared in parallel.
- In User Story 2, T003, T004, and T006 touch different files and can proceed in parallel; T005 must wait for T003 and T004.
- Do not run implementation tasks T002 and T005 in parallel; they both modify `apps/web/src/main/services/providers/vastai/compute-provider.ts`.

---

## Parallel Example: User Story 2

```text
Task: T003 Add missing-mapping progress and terminal-evidence tests in apps/web/tests/unit/vastai-vllm.test.ts
Task: T004 Update unresolved-endpoint expectations in apps/web/tests/unit/silent-server.test.ts
Task: T006 Align the readiness contract and task artifacts in specs/011-mobile-ux-provisioning-readiness/
```

After those tasks are complete, implement T005 in `apps/web/src/main/services/providers/vastai/compute-provider.ts`.

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Add and fail T001 using a recorded provider timeline with a delayed public-port mapping.
2. Implement T002 without weakening inference verification or existing terminal conditions.
3. Validate User Story 1 independently: a model responding through the eventual public mapping becomes ready and is not released for the prior missing-mapping observation.

### Incremental Delivery

1. Deliver User Story 1 to fix the false release when a valid provider mapping appears late.
2. Add User Story 2 to retain useful progress and distinguish unresolved mapping data from actual startup failures.
3. Run T007 and confirm the quickstart scenarios with recorded fixtures only.

## Notes

- Every task uses the required checkbox, sequential ID, optional parallel marker, user-story label where applicable, and a concrete repository path.
- Tests are required by the provisioning lifecycle test-first gate; use injected provider records, clocks, and fetch responses rather than live rentals.
- The previous feature's active-endpoint lifecycle contract remains in force; these tasks update its missing-port rule without changing the session endpoint shape.
