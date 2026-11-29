import { describe, expect, it } from "vitest";
import type { GpuPerformanceSummary, GpuReputation, GpuWorkloadProfile } from "@maia/contracts";
import { createVastComputeProvider } from "../../src/main/services/providers/vastai/compute-provider";
import type {
  VastAiClient,
  VastAiOfferPayload,
} from "../../src/main/services/providers/vastai/client";

const PROFILE: GpuWorkloadProfile = {
  modelType: "text",
  parameterBand: "8-14B",
  runtime: "llamacpp",
  quantizationBand: "q4",
  contextBand: "8-32k",
};

function offer(
  id: number,
  machineId: number,
  overrides: Partial<VastAiOfferPayload> = {},
): VastAiOfferPayload {
  return {
    id,
    machine_id: machineId,
    gpu_name: "RTX 3090",
    gpu_ram: 24_576,
    dph_total: 0.5,
    reliability2: 0.99,
    rentable: true,
    compute_cap: 860,
    inet_down: 2_000,
    inet_up: 900,
    disk_bw: 1_200,
    ...overrides,
  };
}

function reputation(machineId: number, status: GpuReputation["status"]): GpuReputation {
  return {
    machineId,
    gpuName: "RTX 3090",
    status,
    successes: status === "good" ? 5 : 0,
    failures: status === "unstable" ? 1 : 0,
    lastSuccessAt: status === "good" ? "2026-11-29T11:00:00.000Z" : null,
    lastFailureAt: status === "unstable" ? "2026-11-29T11:00:00.000Z" : null,
    lastError: null,
    updatedAt: "2026-11-29T11:00:00.000Z",
  };
}

function summary(machineId: number, rate: number): GpuPerformanceSummary {
  return {
    machineId,
    gpuName: "RTX 3090",
    ...PROFILE,
    medianTokensPerMinute: rate,
    sampleCount: 6,
    lastObservedAt: "2026-11-29T11:00:00.000Z",
    rankingEligible: true,
  };
}

function provider(options: {
  offers: VastAiOfferPayload[];
  reputations?: Map<number, GpuReputation>;
  summaries?: GpuPerformanceSummary[];
  getSummaries?: () => Promise<GpuPerformanceSummary[]>;
}) {
  let query: Record<string, unknown> | null = null;
  const client = {
    async searchOffers(value: Record<string, unknown>) {
      query = value;
      return options.offers;
    },
  } as unknown as VastAiClient;
  const compute = createVastComputeProvider({
    getApiKey: async () => "key",
    getParameterCount: async () => 7_000_000_000,
    clientFactory: () => client,
    getFilters: () => ({
      countries: [],
      datacenters: [],
      minReliability: 0.9,
      maxHourlyMicroUsd: 600_000,
      minDownloadMbps: 1_000,
      minUploadMbps: 200,
      minDiskBandwidthMBps: 500,
    }),
    getReputations: async () => options.reputations ?? new Map(),
    getWorkloadProfile: async () => PROFILE,
    getPerformanceSummaries: options.getSummaries ?? (async () => options.summaries ?? []),
  });

  return {
    compute,
    getQuery: () => query,
  };
}

describe("GPU reliability and throughput ranking", () => {
  it("applies hard filters and quarantine before ranking reliable offers", async () => {
    const offers = [
      offer(1, 101, { rentable: false, inet_down: 5_000 }),
      offer(2, 102, { compute_cap: 700 }),
      offer(3, 103, { inet_down: 300 }),
      offer(4, 104, { dph_total: 0.8 }),
      offer(5, 105, { gpu_ram: 8_192 }),
      offer(6, 106),
      offer(7, 107, { dph_total: 0.55 }),
      offer(8, 108, { dph_total: 0.4 }),
    ];
    const { compute, getQuery } = provider({
      offers,
      reputations: new Map([
        [106, reputation(106, "unstable")],
        [107, reputation(107, "unknown")],
        [108, reputation(108, "good")],
      ]),
      summaries: [summary(106, 9_000), summary(107, 8_000)],
    });

    const selected = await compute.findOffer({ modelId: "org/model" });

    expect(selected?.machineId).toBe(108);
    expect(getQuery()).toMatchObject({
      dph_total: { lte: 0.6 },
      gpu_ram: { gte: 24 * 1024 },
      reliability2: { gte: 0.9 },
    });
  });

  it("uses qualifying throughput only to break ties among comparable reliable offers", async () => {
    const { compute } = provider({
      offers: [offer(1, 201), offer(2, 202)],
      reputations: new Map([
        [201, reputation(201, "good")],
        [202, reputation(202, "good")],
      ]),
      summaries: [summary(201, 80), summary(202, 120)],
    });

    expect((await compute.findOffer({ modelId: "org/model" }))?.machineId).toBe(202);
  });

  it("leaves throughput neutral when evidence is sparse, mismatched, or unavailable", async () => {
    const offers = [offer(1, 301), offer(2, 302)];
    const sparse = { ...summary(301, 1), sampleCount: 4, rankingEligible: true };
    const { compute: sparseCompute } = provider({
      offers,
      summaries: [sparse, summary(302, 500)],
    });
    expect((await sparseCompute.findOffer({ modelId: "org/model" }))?.machineId).toBe(301);

    const wrongProfile = { ...summary(302, 1_000), runtime: "vllm" };
    const { compute: mismatchedCompute } = provider({
      offers,
      summaries: [summary(301, 100), wrongProfile],
    });
    expect((await mismatchedCompute.findOffer({ modelId: "org/model" }))?.machineId).toBe(301);

    const { compute: unavailableCompute } = provider({
      offers,
      getSummaries: async () => {
        throw new Error("portal offline");
      },
    });
    expect((await unavailableCompute.findOffer({ modelId: "org/model" }))?.machineId).toBe(301);
  });
});
