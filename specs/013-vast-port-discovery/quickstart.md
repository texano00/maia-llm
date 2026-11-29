# Quickstart: Validate Vast.ai Port Discovery

This guide validates provider port normalization and startup behavior without a live Vast.ai instance or billable GPU rental.

## Prerequisites

- Node.js 22 or newer
- Repository dependencies installed with `npm install`
- Run commands from the repository root

## Validation Scenarios

### 1. Provider-assigned external port

Run:

```sh
npx vitest run apps/web/tests/unit/vastai-vllm.test.ts
```

Expected result: a recorded instance mapping with an internal model port and a different public host port is probed at the public address; the run reports serving only after the selected model answers inference, and `resolveEndpoint` returns that exact public host and port.

### 2. Missing mapping metadata

Run the same provider test suite with the fixture where `ports` is absent, delayed, or malformed.

Expected result: missing metadata alone does not produce `port_not_published`, destroy the instance, or consume a retry. The fixture ends the wait explicitly or exercises a separate existing terminal condition.

### 3. Silent-server reporting

Run:

```sh
npx vitest run apps/web/tests/unit/silent-server.test.ts
```

Expected result: diagnostics do not claim the host failed to publish a port based only on an unavailable endpoint or missing mapping field.

### 4. Type safety

Run:

```sh
npm run typecheck
```

Expected result: both workspace TypeScript projects pass without new dependencies or session-schema changes.

## Safety Notes

- Tests use mocked provider records and injected network probes; do not rent GPUs in CI.
- Do not scan arbitrary public ports. Probe only an endpoint derived from the provider mapping for the model-serving port.
- A run remains subject to its existing spending cap and explicit stop control while endpoint discovery is unresolved.
