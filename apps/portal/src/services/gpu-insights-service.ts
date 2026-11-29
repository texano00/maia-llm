import type { GpuPerformanceSummary, GpuWorkloadProfile } from "../gpu-insights-contract.js";
import type { GpuReputationService } from "./gpu-reputation-service.js";
import type { GpuPerformanceService } from "./gpu-performance-service.js";

const MACHINE_LIMIT = 200;
const REPORT_LIMIT = 100;

export interface GpuInsightsFilters {
  machineId?: number;
  days: number;
  profile?: GpuWorkloadProfile;
}

export interface GpuInsightMachine {
  machineId: number;
  gpuName: string;
  status: string;
  quarantined: boolean;
  successes: number;
  failures: number;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  updatedAt: string;
  reports: Array<{
    outcome: string;
    failureReason: string | null;
    elapsedMs: number | null;
    reportedAt: string;
  }>;
  performanceSummaries: GpuPerformanceSummary[];
}

export interface GpuInsightsServiceOptions {
  gpus: GpuReputationService;
  performance: GpuPerformanceService;
  now?: () => number;
}

export class GpuInsightsService {
  private readonly now: () => number;

  constructor(private readonly options: GpuInsightsServiceOptions) {
    this.now = options.now ?? (() => Date.now());
  }

  async list(filters: GpuInsightsFilters): Promise<{
    machines: GpuInsightMachine[];
    serverTime: string;
  }> {
    const now = this.now();
    const cutoff = now - filters.days * 24 * 60 * 60_000;
    const machines = filters.machineId
      ? [await this.options.gpus.get(filters.machineId)].filter((machine) => machine !== null)
      : await this.options.gpus.list(MACHINE_LIMIT);
    const summaries = filters.profile
      ? await this.options.performance.summarize(filters.profile)
      : [];
    const summariesByMachine = new Map<number, GpuPerformanceSummary[]>();

    for (const summary of summaries) {
      const current = summariesByMachine.get(summary.machineId) ?? [];
      current.push(summary);
      summariesByMachine.set(summary.machineId, current);
    }

    const projected = await Promise.all(
      machines.map(async (machine) => {
        const reports = await this.options.gpus.history(machine.machineId, REPORT_LIMIT);

        return {
          machineId: machine.machineId,
          gpuName: machine.gpuName,
          status: machine.status,
          quarantined: machine.status === "unstable",
          successes: machine.successes,
          failures: machine.failures,
          lastSuccessAt: machine.lastSuccessAt,
          lastFailureAt: machine.lastFailureAt,
          updatedAt: machine.updatedAt,
          reports: reports
            .filter((report) => {
              const occurredAt = Date.parse(report.reportedAt);
              return Number.isFinite(occurredAt) && occurredAt >= cutoff && occurredAt <= now;
            })
            .map((report) => ({
              outcome: report.outcome,
              failureReason: report.failureReason,
              elapsedMs: report.elapsedMs,
              reportedAt: report.reportedAt,
            })),
          performanceSummaries: summariesByMachine.get(machine.machineId) ?? [],
        } satisfies GpuInsightMachine;
      }),
    );

    return {
      machines: projected,
      serverTime: new Date(now).toISOString(),
    };
  }
}
