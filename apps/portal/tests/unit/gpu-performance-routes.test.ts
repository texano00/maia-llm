import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GpuPerformanceService } from "../../src/services/gpu-performance-service";
import { registerGpuPerformanceRoutes } from "../../src/gpu-performance-routes";

const PROFILE_QUERY =
  "modelType=text&parameterBand=8-14B&runtime=llamacpp&quantizationBand=q4&contextBand=8-32k";

describe("GPU performance routes", () => {
  const apps: ReturnType<typeof Fastify>[] = [];

  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  it("serves normalized summaries for an exact workload profile", async () => {
    const summarize = vi.fn().mockResolvedValue([]);
    const app = Fastify();
    apps.push(app);
    registerGpuPerformanceRoutes(app, {
      service: { summarize } as unknown as GpuPerformanceService,
      internalToken: "secret",
    });

    const response = await app.inject({
      method: "GET",
      url: `/v1/gpu-performance?${PROFILE_QUERY}`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ summaries: [] });
    expect(summarize).toHaveBeenCalledWith({
      modelType: "text",
      parameterBand: "8-14B",
      runtime: "llamacpp",
      quantizationBand: "q4",
      contextBand: "8-32k",
    });
  });

  it("rejects incomplete or unrecognized workload filters", async () => {
    const app = Fastify();
    apps.push(app);
    registerGpuPerformanceRoutes(app, {
      service: { summarize: vi.fn() } as unknown as GpuPerformanceService,
      internalToken: "secret",
    });

    const missingDimension = await app.inject({
      method: "GET",
      url: "/v1/gpu-performance?modelType=text",
    });
    const unknownDimension = await app.inject({
      method: "GET",
      url: `/v1/gpu-performance?${PROFILE_QUERY}&modelId=org%2Fmodel`,
    });

    expect(missingDimension.statusCode).toBe(400);
    expect(unknownDimension.statusCode).toBe(400);
  });
});
