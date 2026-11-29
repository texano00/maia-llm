# Implementation Plan: Vast.ai Port Discovery

**Branch**: `012-vast-port-discovery` | **Date**: 2026-11-29 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/012-vast-port-discovery/spec.md`

## Summary

Fix false startup failures by resolving the provider-assigned public port for the model service and verifying that endpoint with a real inference request. A missing or unreadable mapping for the expected internal port remains an unresolved startup observation, not proof that the model is unreachable and not, by itself, a reason to release or retry the machine.

## Technical Context

**Language/Version**: TypeScript 5.9.3; Node.js 22+

**Primary Dependencies**: Existing `VastAiClient`, `probeInference`, and `@maia/contracts`; no new dependencies.

**Storage**: Existing `sessions.endpoint_host` and `sessions.endpoint_port` fields and the provider's in-memory endpoint map; no migration expected.

**Testing**: Vitest 4.1.12 with recorded provider fixtures and injected clocks/fetch implementations. CI must not rent live GPUs.

**Target Platform**: Maia web application backend running on Node.js; the existing browser surfaces consume the session endpoint.

**Project Type**: Web application and backend service in the npm workspace.

**Performance Goals**: Preserve the existing five-second instance poll and ten-second inference-probe timeout. Begin testing a provider-reported service mapping on the next poll; do not enumerate or scan arbitrary public ports.

**Constraints**: Only a successful inference response establishes readiness. Public ports are provider-assigned and can differ from container ports. Missing mapping data alone must not release a machine. Existing user-stop, spending-cap, fatal-error, instance-gone, and no-progress behavior remains in force. Do not expose host addresses or credentials in operational logs.

**Scale/Scope**: One Vast.ai adapter and the existing model-serving port (8000) across the supported inference engines. Preserve the current endpoint and session contracts; no new provider, UI surface, credential, or persistence model.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status | Evidence |
|---|---|---|
| I. Privacy and User-Controlled Data | PASS | Use only the address of the user's rented instance; retain existing owner-scoped endpoint presentation and keep host addresses, prompts, and credentials out of operational logs. |
| II. Cost Transparency and Spend Safety | PASS | Removing a false release does not remove user control: preserve the live meter, configured hard cap, explicit stop, and existing named release paths. |
| III. Contract-First Provider Isolation | PASS | Specify the provider-mapping and endpoint-verification boundary; keep provider payload interpretation inside the Vast.ai adapter and the existing compute-provider contract. |
| IV. Test-First for Critical Paths | PASS | Add failing fixture-based tests before changing the startup policy; do not use live GPU rentals in CI. |
| V. Web Delivery as the Only Distribution | PASS | Reuse the web backend and existing browser endpoint surfaces; add no desktop runtime or local proxy. |
| VI. Supply-Chain Integrity and Immutable Releases | PASS | No dependency, release, or deployment pipeline changes are in scope. |

No constitution gate failures.

## Project Structure

### Documentation (this feature)

```text
specs/012-vast-port-discovery/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
└── contracts/
    └── endpoint-discovery.md
```

### Source Code (repository root)

```text
apps/web/src/main/services/providers/vastai/
├── client.ts
└── compute-provider.ts
apps/web/tests/unit/
├── vastai-vllm.test.ts
└── silent-server.test.ts
```

**Structure Decision**: Keep provider mapping normalization and candidate verification in the existing Vast.ai adapter. Reuse the existing inference probe, endpoint resolver, session fields, and renderer presentation without changing those layers. Add fixture coverage to the provider and silent-startup unit suites; avoid a new subsystem or data migration.

## Complexity Tracking

No constitution violations or additional architectural complexity are proposed.

## Phase 0: Research

Research findings, decisions, alternatives, and source references are recorded in [research.md](./research.md). No unresolved technical clarifications remain for design.

## Phase 1: Design and Contracts

- [data-model.md](./data-model.md) describes the provider mapping facts and the existing verified-endpoint/session entities; it introduces no new persistent fields.
- [contracts/endpoint-discovery.md](./contracts/endpoint-discovery.md) defines candidate mapping, inference verification, and non-terminal missing-metadata behavior.
- [quickstart.md](./quickstart.md) gives fixture-based validation steps and expected outcomes.

### Constitution Check (Post-Design)

| Principle | Status | Evidence |
|---|---|---|
| I. Privacy and User-Controlled Data | PASS | Endpoint host remains run-owned presentation data; logs continue to omit the host and URL, and no credentials are added to diagnostics. |
| II. Cost Transparency and Spend Safety | PASS | Missing metadata alone no longer destroys a potentially healthy rented machine; existing hard caps, metering, and user stop remain authoritative. |
| III. Contract-First Provider Isolation | PASS | The new contract documents the existing provider-to-readiness boundary without leaking Vast.ai payload shapes into renderer or domain code. |
| IV. Test-First for Critical Paths | PASS | Tests cover healthy alternate mapped ports, absent/malformed mapping metadata, inference-only readiness, and unchanged real terminal conditions using recorded fixtures. |
| V. Web Delivery as the Only Distribution | PASS | No local proxy or platform-specific surface is introduced. |
| VI. Supply-Chain Integrity and Immutable Releases | PASS | No supply-chain or release configuration changes are required. |

All post-design gates pass.
