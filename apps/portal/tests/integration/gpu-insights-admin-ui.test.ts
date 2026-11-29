import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { clearGpuQuarantine, gpuInsights } from "../../ui/src/api.js";
import {
  GpuInsightsResults,
  gpuPerformanceEmptyState,
  gpuPerformanceRankingState,
} from "../../ui/src/App.jsx";

describe("GPU insights admin UI", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("requests bounded history with all normalized workload filters", async () => {
    const fetch = vi.fn(async () => ({
      status: 200,
      ok: true,
      text: async () => JSON.stringify({ machines: [], serverTime: "2026-01-01T00:00:00.000Z" }),
    }));
    vi.stubGlobal("fetch", fetch);

    await gpuInsights({
      machineId: 63158824,
      days: 90,
      modelType: "text",
      parameterBand: "8-14B",
      runtime: "llamacpp",
      quantizationBand: "q4",
      contextBand: "32-128k",
    });

    expect(fetch).toHaveBeenCalledWith(
      "/admin-api/gpu-insights?days=90&machineId=63158824&modelType=text&parameterBand=8-14B&runtime=llamacpp&quantizationBand=q4&contextBand=32-128k",
      expect.objectContaining({ credentials: "same-origin" }),
    );
  });

  it("sends an authenticated same-origin quarantine-clear request", async () => {
    const fetch = vi.fn(async () => ({
      status: 200,
      ok: true,
      text: async () => JSON.stringify({ machineId: 63158824, status: "unknown" }),
    }));
    vi.stubGlobal("fetch", fetch);

    await clearGpuQuarantine(63158824);

    expect(fetch).toHaveBeenCalledWith(
      "/admin-api/gpu-insights/machines/63158824/clear-quarantine",
      expect.objectContaining({ credentials: "same-origin", method: "POST" }),
    );
  });

  it("shows clear empty and sparse workload states", () => {
    expect(gpuPerformanceEmptyState(false, [])).toContain("Select every workload dimension");
    expect(gpuPerformanceEmptyState(true, [])).toContain("No performance samples");
    expect(gpuPerformanceEmptyState(true, [{ sampleCount: 2 }])).toBeNull();
    expect(gpuPerformanceRankingState({ sampleCount: 2, rankingEligible: false })).toContain(
      "Sparse data",
    );
    expect(gpuPerformanceRankingState({ sampleCount: 5, rankingEligible: true })).toBe(
      "Ranking eligible",
    );
  });

  it("renders machine history, sparse performance, and quarantine controls", () => {
    const markup = renderToStaticMarkup(
      createElement(GpuInsightsResults, {
        data: {
          machines: [
            {
              machineId: 63158824,
              gpuName: "RTX 3090",
              status: "unstable",
              quarantined: true,
              successes: 2,
              failures: 1,
              lastSuccessAt: "2026-01-01T00:00:00.000Z",
              lastFailureAt: "2026-01-02T00:00:00.000Z",
              updatedAt: "2026-01-02T00:00:00.000Z",
              reports: [
                {
                  outcome: "failure",
                  failureReason: "not_running_timeout",
                  elapsedMs: 900_000,
                  reportedAt: "2026-01-02T00:00:00.000Z",
                },
              ],
              performanceSummaries: [
                {
                  modelType: "text",
                  parameterBand: "8-14B",
                  runtime: "llamacpp",
                  quantizationBand: "q4",
                  contextBand: "32-128k",
                  medianTokensPerMinute: 12.5,
                  sampleCount: 2,
                  lastObservedAt: "2026-01-02T00:00:00.000Z",
                  rankingEligible: false,
                },
              ],
            },
          ],
        },
        profileSelected: true,
        busyMachineId: null,
        onClear: () => undefined,
      }),
    );

    expect(markup).toContain("RTX 3090");
    expect(markup).toContain("not_running_timeout");
    expect(markup).toContain("Clear quarantine");
    expect(markup).toContain("Median 12.5 tokens/min");
    expect(markup).toContain("2 samples");
    expect(markup).toContain("Sparse data");
    expect(markup).toContain("latest");
  });

  it("renders no matching machine and no matching performance states", () => {
    const emptyMachines = renderToStaticMarkup(
      createElement(GpuInsightsResults, {
        data: { machines: [] },
        profileSelected: false,
        busyMachineId: null,
        onClear: () => undefined,
      }),
    );
    const emptyPerformance = renderToStaticMarkup(
      createElement(GpuInsightsResults, {
        data: {
          machines: [
            {
              machineId: 63158824,
              gpuName: "RTX 3090",
              status: "unknown",
              quarantined: false,
              successes: 0,
              failures: 0,
              lastSuccessAt: null,
              lastFailureAt: null,
              updatedAt: "2026-01-02T00:00:00.000Z",
              reports: [],
              performanceSummaries: [],
            },
          ],
        },
        profileSelected: true,
        busyMachineId: null,
        onClear: () => undefined,
      }),
    );

    expect(emptyMachines).toContain("No GPU history matches these filters");
    expect(emptyPerformance).toContain("No performance samples match this workload");
  });
});
