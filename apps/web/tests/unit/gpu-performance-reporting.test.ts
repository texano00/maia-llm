import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GpuPerformanceSample } from "@maia/contracts";
import { closeDatabase, openDatabase, type DatabaseConnection } from "../../src/main/storage/db";
import { buildGpuPerformanceSample } from "../../src/main/services/gpu/performance";
import { defaultAppSettings } from "../../src/main/services/settings/store";
import {
  SessionOrchestrator,
  type ComputeOffer,
  type InferenceRuntime,
} from "../../src/main/services/sessions/orchestrator";
import { SessionStore } from "../../src/main/services/sessions/store";
import { createMockComputeProvider } from "../../src/main/services/providers/mock-runtime";
import { seedAccount } from "../helpers/accounts";

const MODEL_ID = "org/private-model-name";
const COMPLETED_AT = "2026-11-29T12:15:00.000Z";
const OFFER: ComputeOffer = {
  offerId: 71,
  machineId: 63158824,
  gpuName: "RTX 3090",
  gpuRamGb: 24,
  hourlyRateMicroUsd: 500_000,
  expectedWaitMinutes: 2,
  simulated: false,
};

describe("GPU performance reporting", () => {
  let database: DatabaseConnection;
  let store: SessionStore;
  let clock: number;

  beforeEach(() => {
    database = openDatabase(":memory:");
    seedAccount(database);
    store = new SessionStore(database, "account-test");
    clock = Date.parse(COMPLETED_AT);
  });

  afterEach(() => closeDatabase(database));

  it("defaults contribution to off and builds normalized samples without identifiers", () => {
    expect(defaultAppSettings.gpuPerformanceContribution).toBe(false);
    const sample = buildGpuPerformanceSample({
      machineId: OFFER.machineId,
      gpuName: OFFER.gpuName,
      modelType: "text",
      parameterCount: 9_000_000_000,
      runtime: "llamacpp",
      quantization: "Q4_K_M.gguf",
      contextWindow: 32_000,
      outputTokens: 120,
      tokensReliable: true,
      generationMs: 60_000,
      occurredAt: COMPLETED_AT,
    });

    expect(sample).toMatchObject({
      machineId: 63158824,
      modelType: "text",
      parameterBand: "8-14B",
      runtime: "llamacpp",
      quantizationBand: "q4",
      contextBand: "8-32k",
      outputTokens: 120,
      generationMs: 60_000,
    });
    expect(Object.keys(sample ?? {}).sort()).toEqual(
      [
        "contextBand",
        "generationMs",
        "gpuName",
        "machineId",
        "modelType",
        "occurredAt",
        "outputTokens",
        "parameterBand",
        "quantizationBand",
        "runtime",
      ].sort(),
    );
    expect(sample).not.toHaveProperty("modelId");
    expect(sample).not.toHaveProperty("sessionId");
    expect(sample).not.toHaveProperty("accountId");
    expect(sample).not.toHaveProperty("installId");
  });

  it("omits samples with missing, zero, or unreliable measurements", () => {
    const base = {
      machineId: 1,
      gpuName: "RTX 3090",
      modelType: "text" as const,
      parameterCount: 7_000_000_000,
      runtime: "vllm" as const,
      quantization: null,
      contextWindow: null,
      outputTokens: 1,
      tokensReliable: true,
      generationMs: 1,
      occurredAt: COMPLETED_AT,
    };

    expect(buildGpuPerformanceSample({ ...base, machineId: null })).toBeNull();
    expect(buildGpuPerformanceSample({ ...base, outputTokens: 0 })).toBeNull();
    expect(buildGpuPerformanceSample({ ...base, generationMs: 0 })).toBeNull();
    expect(buildGpuPerformanceSample({ ...base, tokensReliable: false })).toBeNull();
    expect(
      buildGpuPerformanceSample({ ...base, outputTokens: Number.POSITIVE_INFINITY }),
    ).toBeNull();
  });

  it("submits only completed generations while consent is enabled", async () => {
    const submissions: Array<{
      modelId: string;
      outputTokens: number;
      generationMs: number;
      offer: ComputeOffer | null;
    }> = [];
    let consent = false;
    let completion: { tokens: number; tokensReliable: boolean } = {
      tokens: 12,
      tokensReliable: true,
    };
    const inference: InferenceRuntime = {
      async stream() {
        clock += 1_000;
        if (completion.tokens === 0) {
          throw new Error("generation failed");
        }
        return {
          tokens: completion.tokens,
          tokensReliable: completion.tokensReliable,
          text: "done",
        };
      },
    };
    const orchestrator = new SessionOrchestrator({
      store,
      compute: createMockComputeProvider({ offer: OFFER }),
      inference,
      idleTimeoutMinutes: 10,
      now: () => clock,
      gpuPerformanceContributionEnabled: () => consent,
      submitGpuPerformanceSample: async (input) => {
        submissions.push(input);
      },
    });

    const estimate = await orchestrator.createEstimate(MODEL_ID);
    const started = await orchestrator.start({ estimateId: estimate.id, confirmEstimate: true });
    await orchestrator.awaitProvisioning(started.id);
    const sessionId = started.id;

    await orchestrator.send(sessionId, [{ role: "user", content: "first" }], () => undefined);
    expect(submissions).toHaveLength(0);

    consent = true;
    await orchestrator.send(sessionId, [{ role: "user", content: "second" }], () => undefined);
    expect(submissions).toHaveLength(1);
    expect(submissions[0]).toMatchObject({
      modelId: MODEL_ID,
      machineId: OFFER.machineId,
      gpuName: OFFER.gpuName,
      outputTokens: 12,
      generationMs: 1_000,
    });

    completion = { tokens: 12, tokensReliable: false };
    await orchestrator.send(
      sessionId,
      [{ role: "user", content: "estimated tokens" }],
      () => undefined,
    );
    completion = { tokens: 0, tokensReliable: true };
    await expect(
      orchestrator.send(sessionId, [{ role: "user", content: "failed" }], () => undefined),
    ).rejects.toThrow("generation failed");
    expect(submissions).toHaveLength(1);

    await orchestrator.end(sessionId, "user");
    const sample: GpuPerformanceSample | null = buildGpuPerformanceSample({
      machineId: OFFER.machineId,
      gpuName: OFFER.gpuName,
      modelType: "text",
      parameterCount: 9_000_000_000,
      runtime: "llamacpp",
      quantization: "Q4_K_M.gguf",
      contextWindow: 32_000,
      outputTokens: submissions[0]!.outputTokens,
      tokensReliable: true,
      generationMs: submissions[0]!.generationMs,
      occurredAt: COMPLETED_AT,
    });
    expect(sample).not.toBeNull();
  });
});
