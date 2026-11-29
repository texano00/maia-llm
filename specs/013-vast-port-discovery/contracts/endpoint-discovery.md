# Contract: Vast.ai Endpoint Discovery

## Purpose

Define how the Vast.ai provider adapter resolves an externally reachable endpoint for the model-serving process without assuming the public port equals the container's internal port.

## Provider Observation

The adapter consumes the existing Vast.ai instance record:

- instance lifecycle status and status message;
- public host;
- published port mappings, each identifying an internal port/protocol and its provider-assigned public host port;
- container logs when available.

Provider payload details remain inside the Vast.ai adapter. Renderer and session-domain consumers receive only the existing normalized endpoint shape.

## Discovery and Verification

1. Resolve the public host and public port from the provider-reported mapping for the configured model-serving TCP port.
2. Treat the public host port as provider-assigned data; do not substitute the internal port number.
3. Probe the resulting endpoint with the existing inference verification for the run's selected model and run key.
4. Report `serving` and expose the endpoint only after a valid inference response. A connection, open port, provider `running` status, or health-only response is insufficient.
5. Do not scan arbitrary public ports or send run credentials to endpoints that are not tied to the provider's mapping for the configured model-serving port.

## Missing Mapping Behavior

- A missing, delayed, or unparseable mapping is a `waiting` observation, not proof that the model is unreachable.
- The adapter MUST NOT release or retry an instance, or report `port_not_published`, solely because the expected internal-port mapping is absent.
- The adapter continues to observe provider status and available boot evidence. Existing confirmed terminal conditions, spending cap, and user stop remain effective.
- A genuinely verified endpoint that later stops serving is withdrawn according to the existing readiness and session contracts.

## Existing Consumer Shape

No external session contract changes are required. On success, the existing endpoint resolver continues to return:

```text
{ host: publicHost, port: providerAssignedPublicPort }
```

The orchestrator persists the endpoint using the existing run fields and the browser UI continues to display and link to that exact address. Host addresses and credentials MUST NOT be written to operational logs.

## Test Obligations

- A fixture maps internal service port 8000 to a different public host port; inference uses that public port and the run becomes serving.
- A fixture omits the expected mapping; absence alone does not trigger a `port_not_published` release or retry.
- A malformed or delayed mapping remains non-terminal until an existing named condition or a successful endpoint verification decides the outcome.
- A mapped endpoint that accepts a connection but does not answer valid inference is not serving.
- Existing fatal startup, instance-gone, no-progress, user-stop, and spending-cap behavior remains unchanged.
- Tests use mocked provider records and injected fetch/clock behavior; they do not make live provider calls.
