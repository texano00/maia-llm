import {
  deriveTokensPerMinute,
  gpuPerformanceSampleSchema,
  gpuWorkloadProfileSchema,
  type GpuPerformanceSummary,
  type GpuWorkloadProfile,
} from "../gpu-insights-contract.js";
import type { GpuPerformanceRepository } from "../repositories/gpu-performance.js";

const RANKING_WINDOW_MS = 30 * 24 * 60 * 60_000;

export class GpuPerformanceError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "GpuPerformanceError";
  }
}

export interface GpuPerformanceServiceOptions {
  repository: GpuPerformanceRepository;
  now?: () => number;
}

export class GpuPerformanceService {
  private readonly now: () => number;

  constructor(private readonly options: GpuPerformanceServiceOptions) {
    this.now = options.now ?? (() => Date.now());
  }

  async ingest(payload: unknown): Promise<void> {
    const parsed = gpuPerformanceSampleSchema.safeParse(payload);
    if (!parsed.success) {
      throw new GpuPerformanceError(
        400,
        "VALIDATION_FAILED",
        "The GPU performance sample is invalid.",
      );
    }

    const tokensPerMinute = deriveTokensPerMinute(parsed.data);
    if (!Number.isFinite(tokensPerMinute) || tokensPerMinute <= 0) {
      throw new GpuPerformanceError(
        400,
        "VALIDATION_FAILED",
        "The GPU performance rate is invalid.",
      );
    }

    await this.options.repository.append(
      parsed.data,
      tokensPerMinute,
      new Date(this.now()).toISOString(),
    );
  }

  async summarize(payload: unknown): Promise<GpuPerformanceSummary[]> {
    const parsed = gpuWorkloadProfileSchema.safeParse(payload);
    if (!parsed.success) {
      throw new GpuPerformanceError(
        400,
        "VALIDATION_FAILED",
        "The GPU workload profile is invalid.",
      );
    }

    const profile: GpuWorkloadProfile = parsed.data;
    const now = this.now();
    const cutoff = now - RANKING_WINDOW_MS;
    const rows = await this.options.repository.listForProfile(
      profile,
      new Date(cutoff).toISOString(),
      new Date(now).toISOString(),
    );
    const byMachine = new Map<number, typeof rows>();

    for (const row of rows) {
      const group = byMachine.get(row.machineId) ?? [];
      group.push(row);
      byMachine.set(row.machineId, group);
    }

    return [...byMachine.entries()]
      .map(([machineId, machineRows]) => {
        const recent = machineRows.filter((row) => {
          const occurredAt = Date.parse(row.occurredAt);
          return Number.isFinite(occurredAt) && occurredAt >= cutoff && occurredAt <= now;
        });
        const rates = recent
          .map((row) => row.tokensPerMinute)
          .filter((rate) => Number.isFinite(rate) && rate > 0)
          .sort((left, right) => left - right);
        const newest = machineRows[0];

        return {
          machineId,
          gpuName: newest!.gpuName,
          ...profile,
          medianTokensPerMinute: median(rates),
          sampleCount: rates.length,
          lastObservedAt: newest?.occurredAt ?? null,
          rankingEligible: rates.length >= 5,
        };
      })
      .sort((left, right) => left.machineId - right.machineId);
  }
}

function median(values: number[]): number | null {
  if (values.length === 0) {
    return null;
  }

  const middle = Math.floor(values.length / 2);
  const value =
    values.length % 2 === 1 ? values[middle]! : (values[middle - 1]! + values[middle]!) / 2;
  return Math.round(value * 100) / 100;
}
