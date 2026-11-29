import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { gpuWorkloadProfileSchema } from "./gpu-insights-contract.js";
import { GpuPerformanceError, type GpuPerformanceService } from "./services/gpu-performance-service.js";

export function registerGpuPerformanceRoutes(
  app: FastifyInstance,
  options: { service: GpuPerformanceService; internalToken: string | null },
): void {
  app.get("/v1/gpu-performance", async (request, reply) => {
    const profile = gpuWorkloadProfileSchema.safeParse(request.query);
    if (!profile.success) {
      return reply.status(400).send({ error: "invalid_request" });
    }

    return { summaries: await options.service.summarize(profile.data) };
  });

  app.post("/api/v0/gpu-performance", async (request, reply) => {
    if (!authorized(request.headers["x-maia-internal"], options.internalToken)) {
      return reply.status(401).send({ error: "unauthorized" });
    }

    try {
      await options.service.ingest(request.body);
      return reply.status(202).send({ accepted: true });
    } catch (error) {
      if (error instanceof GpuPerformanceError) {
        return reply.status(error.status).send({ error: error.code, message: error.message });
      }
      throw error;
    }
  });
}

function authorized(header: string | string[] | undefined, expected: string | null): boolean {
  if (!expected || typeof header !== "string") {
    return false;
  }

  const supplied = Buffer.from(header);
  const secret = Buffer.from(expected);
  return supplied.length === secret.length && timingSafeEqual(supplied, secret);
}
