import { describe, expect, it, vi } from "vitest";
import type { GpuPerformanceSummary, GpuWorkloadProfile } from "@maia/contracts";
import {
  buildGpuPerformanceSample,
  GpuPerformanceClient,
} from "../../src/main/services/gpu/performance";

const PROFILE: GpuWorkloadProfile = {
  modelType: "text",
  parameterBand: "8-14B",
  runtime: "llamacpp",
  quantizationBand: "q4",
  contextBand: "8-32k",
};

function summary(overrides: Partial<GpuPerformanceSummary> = {}): GpuPerformanceSummary {
  return {
    machineId: 63158824,
    gpuName: "RTX 3090",
    ...PROFILE,
    medianTokensPerMinute: 120,
    sampleCount: 6,
    lastObservedAt: "2026-11-29T11:00:00.000Z",
    rankingEligible: true,
    ...overrides,
  };
}

describe("GPU performance lookup client", () => {
  it("coalesces requests by workload profile and caches results for 60 seconds", async () => {
    let now = 0;
    let resolveFetch: ((response: Response) => void) | undefined;
    const fetchImpl = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    const client = new GpuPerformanceClient({
      fetchImpl,
      getBaseUrl: () => "https://portal.example/",
      now: () => now,
    });

    const first = client.lookup(PROFILE);
    const second = client.lookup(PROFILE);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const requestedUrl = new URL(String(fetchImpl.mock.calls[0]?.[0]));
    expect(requestedUrl.pathname).toBe("/v1/gpu-performance");
    expect(requestedUrl.searchParams.get("runtime")).toBe("llamacpp");

    resolveFetch?.(new Response(JSON.stringify({ summaries: [summary()] }), { status: 200 }));
    await expect(Promise.all([first, second])).resolves.toEqual([[summary()], [summary()]]);
    await client.lookup(PROFILE);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    now = 60_001;
    const refreshed = client.lookup(PROFILE);
    resolveFetch?.(new Response(JSON.stringify({ summaries: [summary()] }), { status: 200 }));
    await expect(refreshed).resolves.toEqual([summary()]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("ignores mismatched profile data and fails open on malformed responses", async () => {
    const logger = { warn: vi.fn() };
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            summaries: [summary({ runtime: "vllm" })],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response("{", { status: 200 }));
    const client = new GpuPerformanceClient({ fetchImpl, logger });

    await expect(client.lookup(PROFILE)).resolves.toEqual([]);
    await expect(client.lookup({ ...PROFILE, contextBand: "<=8k" })).resolves.toEqual([]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith(
      "GPU performance lookup unavailable; ranking remains neutral",
      expect.objectContaining({ reason: expect.any(String) }),
    );
  });

  it("aborts a stalled lookup at its timeout and keeps offer ranking neutral", async () => {
    const fetchImpl = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
            once: true,
          });
        }),
    );
    const logger = { warn: vi.fn() };
    const client = new GpuPerformanceClient({ fetchImpl, logger, timeoutMs: 10 });

    await expect(client.lookup(PROFILE)).resolves.toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      "GPU performance lookup unavailable; ranking remains neutral",
      expect.objectContaining({ reason: expect.any(String) }),
    );
  });

  it("submits only normalized sample fields with the server-side service token", async () => {
    const fetchImpl = vi.fn(async () => new Response('{"accepted":true}', { status: 202 }));
    const client = new GpuPerformanceClient({
      fetchImpl,
      getBaseUrl: () => "https://portal.example",
      getInternalToken: () => "service-secret",
    });
    const sample = buildGpuPerformanceSample({
      machineId: 63158824,
      gpuName: "RTX 3090",
      modelType: "text",
      parameterCount: 9_000_000_000,
      runtime: "llamacpp",
      quantization: "Q4_K_M.gguf",
      contextWindow: 32_000,
      outputTokens: 120,
      tokensReliable: true,
      generationMs: 60_000,
      occurredAt: "2026-11-29T12:15:00.000Z",
    });

    await client.submit(sample!);

    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(new URL(String(url)).pathname).toBe("/api/v0/gpu-performance");
    expect((init as RequestInit).headers).toMatchObject({
      "x-maia-internal": "service-secret",
    });
    const body = JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      machineId: 63158824,
      outputTokens: 120,
      generationMs: 60_000,
      quantizationBand: "q4",
    });
    expect(body).not.toHaveProperty("modelId");
    expect(body).not.toHaveProperty("sessionId");
    expect(body).not.toHaveProperty("accountId");
    expect(body).not.toHaveProperty("service-secret");
  });
});
