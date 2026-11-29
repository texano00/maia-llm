import {
  gpuPerformanceSampleRecordSchema,
  gpuPerformanceSampleSchema,
  type GpuPerformanceSample,
  type GpuPerformanceSampleRecord,
  type GpuWorkloadProfile,
} from "../gpu-insights-contract.js";
import type { SqlDatabase } from "../db/database.js";

export interface GpuPerformanceRow extends GpuPerformanceSampleRecord {
  receivedAt: string;
}

export interface GpuPerformanceRepository {
  append(sample: GpuPerformanceSample, tokensPerMinute: number, receivedAt: string): Promise<void>;
  listForProfile(
    profile: GpuWorkloadProfile,
    since: string,
    until: string,
  ): Promise<GpuPerformanceRow[]>;
}

export function createGpuPerformanceRepository(db: SqlDatabase): GpuPerformanceRepository {
  return {
    async append(sample, tokensPerMinute, receivedAt) {
      await db.execute(
        `INSERT INTO gpu_performance_samples
          (machine_id, gpu_name, model_type, parameter_band, runtime, quantization_band,
           context_band, output_tokens, generation_ms, tokens_per_minute, occurred_at, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          sample.machineId,
          sample.gpuName,
          sample.modelType,
          sample.parameterBand,
          sample.runtime,
          sample.quantizationBand,
          sample.contextBand,
          sample.outputTokens,
          sample.generationMs,
          tokensPerMinute,
          sample.occurredAt,
          receivedAt,
        ],
      );
    },

    async listForProfile(profile, since, until) {
      const rows = await db.query(
        `SELECT machine_id, gpu_name, model_type, parameter_band, runtime, quantization_band,
                context_band, output_tokens, generation_ms, tokens_per_minute, occurred_at,
                received_at
           FROM gpu_performance_samples
          WHERE model_type = ? AND parameter_band = ? AND runtime = ?
            AND quantization_band = ? AND context_band = ? AND occurred_at >= ? AND occurred_at <= ?
          ORDER BY occurred_at DESC, machine_id ASC`,
        [
          profile.modelType,
          profile.parameterBand,
          profile.runtime,
          profile.quantizationBand,
          profile.contextBand,
          since,
          until,
        ],
      );

      return rows.map((row) => {
        const sample = gpuPerformanceSampleSchema.parse({
          machineId: Number(row.machine_id),
          gpuName: String(row.gpu_name),
          modelType: row.model_type,
          parameterBand: row.parameter_band,
          runtime: row.runtime,
          quantizationBand: row.quantization_band,
          contextBand: row.context_band,
          outputTokens: Number(row.output_tokens),
          generationMs: Number(row.generation_ms),
          occurredAt: String(row.occurred_at),
        });
        const record = gpuPerformanceSampleRecordSchema.parse({
          ...sample,
          tokensPerMinute: Number(row.tokens_per_minute),
        });

        return { ...record, receivedAt: String(row.received_at) };
      });
    },
  };
}
