# Feature Specification: GPU Reliability Insights

**Feature Branch**: `014-gpu-reliability-insights`

**Created**: 2026-11-29

**Status**: Draft

**Input**: User description: "If vast.ai says `Status: not running` after N minutes, replace that GPU with a fresh one using the usual retry mechanism. Maintain insights from rented GPUs to improve MaiaLLM provisioning: exclude unresponsive GPUs, prefer working GPUs using recent statistics, measure tokens per minute for model types and configurations, and show these insights in the private portal."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A stalled GPU is replaced automatically (Priority: P1)

A person starts a model on a rented GPU. If the provider continues to report that
the instance is not running beyond the configured startup grace period, MaiaLLM
releases that machine and continues through its existing retry flow with a
different eligible machine. The person sees the attempt advance or receive a
clear final failure if no retry remains; the system does not mistake a missing
port mapping alone for a stopped machine.

**Why this priority**: A machine that never starts the container cannot serve the
model, while it may continue to incur cost. Replacing it promptly protects the
person's time and avoids repeating the same failure on the same host.

**Independent Test**: Simulate an instance whose provider status remains
`not running` past the configured threshold, followed by a healthy replacement.
Verify that the first instance is released, the usual retry limit is respected,
and the replacement can become ready.

**Acceptance Scenarios**:

1. **Given** a rented instance whose provider status remains `not running` for
   the configured no-container-start period, **When** that period expires,
   **Then** MaiaLLM releases the instance and retries on a different eligible
   machine using the existing retry limit.
2. **Given** the current machine has failed this startup attempt, **When** the
   retry flow selects another offer, **Then** it does not select the same
   machine again.
3. **Given** a machine reports `running` before the threshold, **When** the
   model is still loading, **Then** the run remains in provisioning and is not
   retried solely because model logs or a port mapping are absent.
4. **Given** the person stops the run or a spending limit ends it, **When** a
   retry would otherwise occur, **Then** no replacement machine is rented.
5. **Given** all configured attempts fail, **When** the final attempt ends,
   **Then** the run reports the actual startup failure and confirms that no
   rented instance remains active.

### User Story 2 - Provisioning favors reliable machines (Priority: P1)

MaiaLLM maintains a reliability history for rented GPU machines. A machine that
fails to start within the configured period is quarantined from subsequent
provisioning. Machines with recent successful starts are preferred among offers
that already satisfy the person's model, hardware, price, and other hard
constraints.

**Why this priority**: Recovering once is not enough if the same unreliable host
is chosen again. Reusing observed outcomes improves future starts without
overriding the person's requirements or spending limits.

**Independent Test**: Feed offer selection recorded outcomes for two otherwise
eligible machines, one recently successful and one recently unresponsive, plus
comparable throughput measurements. Verify that the unresponsive machine is
excluded and the reliable, faster machine is preferred without violating the
price or hardware filters.

**Acceptance Scenarios**:

1. **Given** an instance fails the no-container-start threshold, **When** its
   machine is considered for later provisioning, **Then** that machine is
   excluded during its quarantine period.
2. **Given** multiple offers meet all hard requirements, **When** recent
   reliability history is available, **Then** offers with stronger recent
   successful-start evidence are preferred over otherwise comparable offers.
3. **Given** reliable machines have comparable success history and consented
   performance measurements for the requested workload, **When** offers are
   ranked, **Then** the stronger measured throughput may improve an offer's
   preference without overriding hard constraints.
4. **Given** reliability history is stale or unavailable, **When** offers are
   ranked, **Then** the system uses its existing safe selection behavior rather
   than treating missing history as proof of failure or success.
5. **Given** a quarantined machine becomes eligible for re-evaluation after its
   quarantine period, **When** the provider lists it as available, **Then** it
   may be selected again and its next confirmed outcome updates its standing.

### User Story 3 - The service learns comparable generation speed (Priority: P2)

A person may explicitly allow MaiaLLM to contribute content-free performance
measurements. For eligible completed generations, MaiaLLM records generated
tokens per minute alongside normalized model and runtime configuration
dimensions. These measurements help compare GPU performance under comparable
conditions without retaining prompts, responses, or an account's identity.

**Why this priority**: A GPU can start reliably but still perform poorly for a
particular model or configuration. Comparable throughput measurements let
MaiaLLM improve performance-aware selection and projections.

**Independent Test**: With performance contribution enabled, complete a
generation with a known output-token count and duration. Verify that the
resulting measurement is grouped by the expected normalized model and runtime
dimensions and contains no conversation or account identifiers. Repeat with
contribution disabled and verify no performance sample is retained.

**Acceptance Scenarios**:

1. **Given** the account owner has explicitly enabled performance contribution
   and a generation completes, **When** its measurement is recorded, **Then**
   generated tokens per minute and the normalized model, runtime, and GPU
   dimensions are available for comparison.
2. **Given** performance contribution is disabled, **When** a generation
   completes, **Then** no per-run throughput sample or model-configuration
   profile is retained for cross-run analysis.
3. **Given** measurements have different model or runtime configurations,
   **When** performance is compared, **Then** the portal keeps their
   configuration groups distinct and shows sample counts and recency.
4. **Given** a generation has no reliable token count or timing, **When** its
   performance record is considered, **Then** it is omitted from throughput
   statistics rather than recorded as zero.

### User Story 4 - An operator reviews GPU insights in the private portal (Priority: P2)

An authenticated operator opens a GPU insights view in the private portal to
review machine reliability, recent startup outcomes, quarantine state, and
available throughput statistics. The view helps the operator understand which
machines to avoid and where measured performance is strongest without exposing
the people or conversations behind those measurements.

**Why this priority**: Operators need to verify that reliability-based routing
is working and understand the evidence behind the service's choices.

**Independent Test**: Sign into the private portal with operator access, open
GPU insights, and verify that seeded reliability and performance records are
visible with status, recency, sample counts, and configuration filters. Verify
that a non-operator cannot access the view or its data.

**Acceptance Scenarios**:

1. **Given** an authenticated operator, **When** they open GPU insights,
   **Then** they can review machines, recent startup outcomes, quarantine
   status, and the latest available performance statistics.
2. **Given** an operator filters performance by model and configuration,
   **When** results are shown, **Then** each group includes its measured
   tokens-per-minute summary, sample count, and last-observed time.
3. **Given** a non-operator requests the insights view or its data, **When**
   access is checked, **Then** the request is denied without revealing whether
   a machine or measurement exists.
4. **Given** the insights view is empty or measurements are sparse, **When** the
   operator opens it, **Then** the portal clearly distinguishes no data from
   poor performance and does not imply a reliable ranking from too few samples.

### Edge Cases

- The provider's `actual_status` is empty while its lifecycle status reports a
  different value; only the provider's authoritative, normalized lifecycle
  status may drive the no-running threshold.
- Provider status briefly changes or is unavailable during startup; a transient
  poll failure must not immediately trigger a retry or extend the threshold
  indefinitely.
- A model is reachable even though provider port metadata is absent; this
  remains governed by verified inference readiness and must not be classified
  as a `not running` failure.
- The provider reports a terminal failure before the configured threshold; the
  existing immediate terminal-failure behavior takes precedence.
- Every retry offer is filtered by user hardware, price, compatibility, and
  budget constraints before reliability or throughput ranking is applied.
- A machine has no history, conflicting history, or very few measurements; it
  must not be treated as definitively good or bad based on missing or weak
  evidence.
- The person disables performance contribution after earlier samples exist;
  future per-run samples stop, while previously stored aggregate data follows
  the product's deletion and retention rules.
- A provider machine identifier is reused, removed, or unavailable; old
  reputation must not be attributed to a different machine without verified
  identity continuity.
- Portal data is accessed by a non-operator or includes malformed provider or
  runtime data; access stays restricted and invalid observations are excluded
  from rankings.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The system MUST treat a provider-reported `not running` status that
  persists for the configured no-container-start period as a failed startup
  attempt.
- **FR-002**: On that failed attempt, the system MUST release the instance and
  continue through the existing retry mechanism with a different eligible
  machine, subject to the existing retry limit, user cancellation, spending
  limits, and teardown guarantees.
- **FR-003**: The system MUST NOT retry or release a machine solely because a
  provider port mapping is absent when the machine or model has other evidence
  of progress or a verified serving endpoint.
- **FR-004**: A machine that fails the no-container-start period MUST be
  excluded from the remaining attempts in the same run and from subsequent
  provisioning during the existing unstable-machine quarantine (six hours by
  default, configurable by deployment). An operator MUST be able to review and
  clear an incorrect quarantine.
- **FR-005**: The system MUST retain content-free machine reliability outcomes
  needed to exclude unresponsive machines and rank eligible offers, without
  retaining account identity, conversation identity, prompts, responses,
  credentials, or network addresses in those records.
- **FR-006**: Offer selection MUST apply the person's compatibility, hardware,
  price, and spending constraints before ranking eligible offers by recent
  reliability evidence and, when workload profiles are comparable, consented
  throughput evidence. Missing or stale history MUST NOT disqualify an offer
  by itself.
- **FR-007**: A confirmed successful startup MUST update the machine's
  reliability history with its outcome and recency; failures MUST retain a
  normalized reason and elapsed time.
- **FR-008**: The system MUST calculate generated tokens per minute only when a
  reliable generated-token count and generation duration are available, and
  MUST group measurements by normalized model type/size, runtime, model
  configuration, and GPU characteristics.
- **FR-009**: The system MUST require explicit account-owner consent before
  retaining per-run model-configuration and throughput measurements for
  cross-run analysis. The account owner MUST be able to change this consent at
  any time. Disabling consent MUST stop future performance samples without
  preventing GPU provisioning.
- **FR-010**: Performance and reliability records MUST NOT contain conversation
  content, prompt or response text, API keys, account email, account ID,
  installation ID, session ID, or full host/network address.
- **FR-011**: The private portal MUST expose the GPU insights view and its data
  only to authenticated operators.
- **FR-012**: The portal MUST show each machine's provider identifier and GPU
  characteristics, reliability status, recent startup outcomes, quarantine
  state, last-observed time, and available performance summaries with sample
  counts and normalized model/configuration dimensions.
- **FR-013**: The portal MUST distinguish unavailable, stale, and insufficient
  measurement data from poor measured performance.
- **FR-014**: The portal MUST NOT reveal user or conversation identity, content,
  credentials, or full host/network addresses through the insights view,
  filters, exports, or error messages.
- **FR-015**: The system MUST retain de-identified, consented performance
  samples and their aggregates indefinitely for long-term service optimization.

### Key Entities *(include if feature involves data)*

- **GPU machine profile**: A provider machine's stable identity, GPU
  characteristics, current quarantine state, and content-free reliability
  history used for future offer selection.
- **Provisioning outcome**: A normalized startup result for a rented machine,
  including outcome category, elapsed time, observation time, and whether the
  model became ready.
- **Performance aggregate**: A consented, content-free summary of generated
  tokens per minute for a normalized model/runtime/configuration and GPU
  profile, with sample count, last-observed time, and validity.
- **Operator insight**: A private-portal presentation of machine reliability
  and aggregated performance evidence, restricted to operators and detached
  from account and conversation identity.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In 100% of controlled startup tests where provider status remains
  `not running` beyond the configured threshold, MaiaLLM releases that instance
  and attempts the next eligible machine without exceeding the configured retry
  count.
- **SC-002**: In 100% of offer-selection tests, a machine in its quarantine
  period is not selected, and eligible-machine ranking never overrides a
  person's hardware, compatibility, or spending constraints.
- **SC-003**: In 100% of tests with recent successful reliability history,
  otherwise comparable eligible machines with stronger reliability and
  comparable consented throughput evidence rank ahead of machines with weaker
  evidence; stale or missing history does not create a false exclusion.
- **SC-004**: For every valid, consented performance sample, the recorded
  tokens-per-minute value matches generated tokens divided by generation
  duration to within 1% rounding error, with normalized configuration and sample
  count available in the portal.
- **SC-005**: In 100% of consent-disabled tests, no new per-run performance
  sample is retained, while provisioning and reliability handling continue.
- **SC-006**: 100% of non-operator requests for GPU insight data are denied, and
  automated privacy checks find no account/session identifiers, conversation
  content, credentials, or full host/network addresses in portal responses.
- **SC-007**: An operator can identify the latest reliable machine outcomes
  and compare available performance groups from the private portal without
  leaving that view.

## Assumptions

- The existing no-progress boot threshold is the default no-container-start
  period (15 minutes unless deployment configuration changes it); the feature
  reuses that established setting rather than introducing a separate
  user-facing timer.
- A machine that crosses the threshold uses the existing unstable-machine
  quarantine (six hours by default, configurable by deployment); the operator
  can clear a false quarantine, and a later confirmed successful start updates
  its reliability standing.
- Retry count, cost estimates, user hardware preferences, and teardown behavior
  remain governed by the existing provisioning flow.
- Essential machine startup outcomes are retained as content-free operational
  reliability records without account or session identity. Detailed
  model-configuration and throughput samples are retained only with explicit
  account-owner consent, consistent with the product's privacy requirements.
- Tokens per minute means generated output tokens divided by generation time;
  it excludes prompt-processing and model-loading time.
- The private portal's existing operator authentication and authorization
  govern access; GPU insights do not create a new administrative role.
- Performance contribution is off until the account owner explicitly enables
  it. Measurements are de-identified before aggregation and are not linked to
  an account or conversation afterward.
- Consented performance samples and aggregates are retained indefinitely.
  Revoking consent stops future samples; because stored samples are not linked to
  an account, prior samples cannot be attributed to an owner for individual
  deletion.
