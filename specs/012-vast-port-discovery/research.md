# Research: Vast.ai Port Discovery

## Findings

1. The Vast.ai adapter currently requests the model service on internal port 8000. When a matching map is present, `readMappedPort` already uses its `HostPort`, so a dynamic external port is supported. The false-negative is the missing-map path: inference is probed only after a mapping and host are found; if they are absent, the provider wait loop throws `port_not_published` after `missingPortTimeoutMs` (90 seconds by default). See [client.ts](../../apps/web/src/main/services/providers/vastai/client.ts) and [compute-provider.ts](../../apps/web/src/main/services/providers/vastai/compute-provider.ts).
2. The project already has a suitable readiness check: `probeInference` sends a small request for the selected model and only returns `serving` when the inference response is valid. `resolveEndpoint` and the session endpoint fields already carry the verified host and public port. See [readiness.ts](../../apps/web/src/main/services/sessions/readiness.ts), [orchestrator.ts](../../apps/web/src/main/services/sessions/orchestrator.ts), and [session-boot.md](../../specs/011-mobile-ux-provisioning-readiness/contracts/session-boot.md).
3. Vast.ai's official [Networking & Ports guide](https://docs.vast.ai/guides/instances/connect/networking.md) states that an internal open port is mapped to a randomly assigned external port. Its example expresses the mapping as `PUBLIC_IP:external-port -> internal-port/protocol`; it also documents provider-supplied `VAST_TCP_PORT_X` values for internal TCP ports. Therefore, the external port must be read as a provider-assigned value, not inferred by copying the internal port number.
4. Existing tests already inject the provider instance response, clock, and fetch implementation, so the false-negative behavior can be tested without renting a machine. The current negative test explicitly expects a timeout when the instance has no reported ports; it must be changed to assert that missing metadata alone does not terminate startup. See [vastai-vllm.test.ts](../../apps/web/tests/unit/vastai-vllm.test.ts) and [silent-server.test.ts](../../apps/web/tests/unit/silent-server.test.ts).

## Decisions

### Decision: Treat the published external port as provider data and verify it with inference

Normalize the provider-reported mapping for the configured model-serving port, including supported provider payload variants, and use its public host port to form the endpoint candidate. Keep the existing inference probe as the sole readiness verdict and pass the exact verified endpoint through the existing resolver and session record.

**Rationale**: Vast.ai assigns external ports dynamically; the model's internal service port does not reveal the public port. A real inference response both confirms the endpoint and guards against declaring a merely open or unrelated service ready.

**Alternatives considered**:

- Require the external port number to equal 8000: rejected because Vast.ai assigns a random external port.
- Treat a missing mapping as proof that no endpoint is reachable: rejected because metadata absence is not a successful reachability test and caused the reported healthy-run failure.
- Scan arbitrary public ports on the instance IP: rejected because it is unbounded, sends traffic to unrelated services, and is unnecessary when the provider supplies mapping data.
- Read `VAST_TCP_PORT_8000` from inside the container as the primary source: not selected because the current backend has no safe read path for container environment values, and adding one would require launch instrumentation. The provider instance mapping remains the bounded source of public endpoint candidates.

### Decision: Missing or malformed mapping metadata is non-terminal by itself

Continue the existing provisioning observation loop when the expected mapping is absent or cannot be parsed. Do not raise `port_not_published`, release the instance, or spend a startup retry solely for this condition. Keep existing confirmed fatal, gone, no-progress, spending-cap, and user-stop paths intact.

**Rationale**: The app cannot prove endpoint unavailability from a missing field. Continuing allows later provider observations or actual inference evidence to establish the outcome, while the existing cap and explicit stop preserve cost control.

**Alternatives considered**:

- Keep the fixed 90-second missing-port release: rejected because it reproduces the reported premature stop.
- Remove all terminal startup conditions: rejected because genuinely failed or stalled instances still need existing named release paths.

## Unresolved Questions

None for the planned scope. The implementation must use provider-reported mapping data and must not guess or scan an unreported port.
