# Quickstart: GPU Reliability Insights

## Prerequisites

- Node.js 22 and repository dependencies installed.
- Run all provider scenarios with recorded fixtures or mock-provider mode.
- Do not use a live Vast.ai instance or make billable provider calls in CI.

## Focused validation

From the repository root:

```sh
npm test -- apps/web/tests/unit/startup-unknown-status.test.ts apps/web/tests/unit/vastai-vllm.test.ts
npm run test:contract
npm run test:integration
npm run typecheck
npm run build
npm run -w @maia/portal build:admin
```

Add focused tests for the new portal performance service and admin routes to
the corresponding `apps/portal/tests/unit` and `apps/portal/tests/integration`
suites before implementation.

## Required scenarios

1. **Persistent non-running state**: With a fake clock and recorded provider
   responses, keep lifecycle `cur_state` at `not running` for the configured
   15-minute threshold while changing `status_msg`. Verify a single retryable
   timeout, instance release, and selection of a different machine within the
   existing attempt limit.
2. **Transient status observation**: Include an isolated failed poll and then
   a `running` transition before the threshold. Also conflict
   `actual_status=not running` with `cur_state=running`. Verify no premature
   retry and that the state timer is cleared only by authoritative lifecycle
   state.
3. **Port metadata independence**: Omit provider port metadata while preserving
   running/progress/verified-serving evidence. Verify it is not classified as a
   non-running failure.
4. **Quarantine and fail-open**: Verify the failed machine is skipped during
   its six-hour default quarantine, an operator can clear a false quarantine,
   and reputation-service failure does not block eligible provisioning.
5. **Consent and data minimization**: With contribution disabled, complete a
   run and verify no performance sample is submitted. Enable it and verify
   `outputTokens * 60000 / generationMs` and normalized workload dimensions;
   verify strict rejection of extra identity/content/address keys and rejection
   of submissions without the server-to-server service token.
6. **Indefinite, de-identified retention**: Verify samples remain available
   across subsequent queries and contain no account, install, session,
   conversation, raw model ID, request body, or source address.
7. **Ranking evidence**: Verify fewer than five or older-than-30-day samples
   remain neutral; qualifying workload-matched medians may affect preference
   only after hard offer constraints and quarantine filters.
8. **Portal authorization**: Verify operators can filter and review insights
   and clear quarantine; non-operators receive denial without machine-specific
   information. Verify responses omit legacy raw error strings.

## Expected outcome

The test fixtures prove state-specific timeout behavior independent of message
churn, standard retry/teardown behavior, opt-in performance capture, safe
ranking, and operator-only visibility. Provisioning continues when optional
reputation/performance lookups are unavailable.
