# Feature Specification: Vast.ai Port Discovery

**Feature Branch**: `012-vast-port-discovery`

**Created**: 2026-11-29

**Status**: Draft

**Input**: User description: "Fix startup failure when a healthy model is reachable through a provider-assigned public port, but the expected port mapping is reported missing and the machine is stopped."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Keep a reachable model running (Priority: P1)

A person starts a model on a rented machine. The model is already answering inference requests through its public address, but the public port differs from the port the model uses inside the machine or the provider does not report the expected mapping. The person needs the product to recognize the working endpoint and keep the model available rather than stopping a healthy run.

**Why this priority**: A false startup failure interrupts usable work and can make the person pay for a machine that the product incorrectly abandons.

**Independent Test**: Use a recorded provider run where a valid inference response is available on an alternate public port. Verify the run becomes ready, remains active, and displays the same working public address and port.

**Acceptance Scenarios**:

1. **Given** a model that answers a valid inference request through its provider-assigned public address and port, **When** the product checks startup readiness, **Then** it marks the run ready and does not stop or retry the machine merely because the public port differs from the model's internal service port.
2. **Given** the provider does not report a mapping for the expected port but the model answers inference through another public port, **When** the product discovers and verifies the endpoint, **Then** it displays a usable link to that exact address and port.
3. **Given** a run is ready through a discovered endpoint, **When** the person uses the model, **Then** requests reach the model associated with that run.

### User Story 2 - Distinguish an unavailable endpoint from a missing mapping (Priority: P2)

A person starts a model whose public endpoint cannot yet be verified. They need a clear startup status that does not mistake missing provider mapping information for proof that the model failed, while still being told when the machine or model actually becomes unavailable.

**Why this priority**: Reliable recovery depends on reporting the observed problem accurately instead of discarding a potentially healthy, billable run.

**Independent Test**: Use recorded runs with missing mapping metadata: one where inference succeeds through an alternate port and one where no endpoint answers. Verify that only the reachable model is marked ready, and neither run is stopped solely because a particular mapping is absent.

**Acceptance Scenarios**:

1. **Given** no endpoint has been verified and the provider omits the expected port mapping, **When** the machine and model continue to make startup progress, **Then** the run remains in provisioning and is not released for that omission alone.
2. **Given** no public endpoint answers a valid inference request, **When** an existing named terminal condition is confirmed, **Then** the run is reported with that actual condition and follows the established release behavior; it is not reported as a model-load failure solely due to the missing mapping.
3. **Given** a previously verified endpoint stops serving, **When** the next health check confirms it is unavailable, **Then** the product withdraws the usable link and reports that the run is no longer serving.

### Edge Cases

- Provider mapping data arrives after the model begins serving; discovery must continue without treating the initial absence as a terminal failure.
- Several public ports are available; only an address that answers a valid inference request for the selected model may be presented as serving.
- A port answers connections but the model does not return a valid inference response; the run must not become ready.
- Provider metadata reports a stale or incorrect port while another public port serves the model; the verified endpoint takes precedence.
- The machine exits, the model reports a fatal startup failure, or the run otherwise meets an existing named release condition; established release behavior remains in force.
- A verified endpoint changes or stops serving after readiness; the displayed link must not continue to advertise a stale endpoint.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The system MUST discover the externally reachable address and port that actually serve the selected model; it MUST NOT assume that the public port is numerically identical to the model's internal service port.
- **FR-002**: The system MUST mark a run ready only after a valid inference request for the selected model succeeds through the discovered public endpoint.
- **FR-003**: The absence of provider mapping information for an expected port MUST NOT, by itself, be treated as evidence that the model failed, nor trigger stopping, releasing, or retrying the machine.
- **FR-004**: While endpoint discovery is incomplete, the system MUST keep the run in provisioning and MUST NOT present an unverified address as a usable endpoint, provided no existing named terminal release condition has been confirmed.
- **FR-005**: For a ready run, the system MUST associate and display the exact public address and port that passed inference verification, and the displayed link MUST direct the person to that endpoint.
- **FR-006**: The system MUST report `port_not_published` only after establishing that no available public endpoint serves the model; a missing mapping for the expected internal port alone MUST NOT qualify as that release reason. When no endpoint is verified, the system MUST distinguish endpoint unavailability from a model-load failure and follow other existing named release conditions when confirmed.
- **FR-007**: If a verified endpoint stops serving or changes, the system MUST stop presenting the stale address as usable and update the run's serving status.

### Key Entities *(include if feature involves data)*

- **Model run**: A rented model startup and serving session, with its current lifecycle state and any confirmed release reason.
- **Verified serving endpoint**: The public address and port where the selected model has answered a valid inference request; it is associated with its model run and is usable only while the run serves.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In 100% of recorded test runs where the model answers a valid inference request through a public port different from its internal service port, the run becomes ready and is not stopped or retried solely because of that difference.
- **SC-002**: Zero runs with a verified, serving endpoint are released solely because provider metadata omits the expected port mapping.
- **SC-003**: In 100% of runs marked ready, the address shown to the person is the same address and port through which the successful inference check was completed.
- **SC-004**: In 100% of test runs without a successful inference response, the run is not presented as ready; unless model-load failure is independently confirmed, its status identifies the endpoint as unverified or unavailable instead of reporting a model-load failure.

## Assumptions

- A model is considered reachable only when it answers an inference request for the selected model; an open connection or container status alone is insufficient.
- Existing readiness, user-stop, spending-cap, and named terminal-release rules remain in force; this feature refines public endpoint discovery and does not weaken cost or lifecycle safeguards.
- Provider-assigned public ports may differ between machine instances and need not match a fixed number.
