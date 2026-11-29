import { z } from "zod";

export const failureReasonSchema = z.enum([
  "not_running_timeout",
  "instance_terminal",
  "container_start",
  "no_progress",
  "other_startup_failure",
]);

export const gpuModelTypeSchema = z.enum([
  "text",
  "text-to-image",
  "image-to-text",
  "image-to-image",
]);

export const gpuParameterBandSchema = z.enum([
  "unknown",
  "0-7B",
  "8-14B",
  "15-30B",
  "31-70B",
  ">70B",
]);

export const gpuRuntimeSchema = z.enum(["vllm", "llamacpp"]);

export const gpuQuantizationBandSchema = z.enum([
  "unknown",
  "q2",
  "q3",
  "q4",
  "q5",
  "q6",
  "q8",
  "f16",
  "other",
]);

export const gpuContextBandSchema = z.enum(["unknown", "<=8k", "8-32k", "32-128k", ">128k"]);

export const gpuPerformanceSampleSchema = z
  .object({
    machineId: z.number().int().positive(),
    gpuName: z.string().max(120),
    modelType: gpuModelTypeSchema,
    parameterBand: gpuParameterBandSchema,
    runtime: gpuRuntimeSchema,
    quantizationBand: gpuQuantizationBandSchema,
    contextBand: gpuContextBandSchema,
    outputTokens: z.number().int().positive(),
    generationMs: z.number().int().positive(),
    occurredAt: z.iso.datetime(),
  })
  .strict();

export const gpuPerformanceSampleRecordSchema = gpuPerformanceSampleSchema
  .extend({
    tokensPerMinute: z.number().finite().positive(),
  })
  .strict()
  .refine(
    (sample) =>
      Math.abs(sample.tokensPerMinute - deriveTokensPerMinute(sample)) <=
      deriveTokensPerMinute(sample) * 0.01,
    { message: "tokensPerMinute must match the measured output rate" },
  );

export const gpuWorkloadProfileSchema = z
  .object({
    modelType: gpuModelTypeSchema,
    parameterBand: gpuParameterBandSchema,
    runtime: gpuRuntimeSchema,
    quantizationBand: gpuQuantizationBandSchema,
    contextBand: gpuContextBandSchema,
  })
  .strict();

export const gpuPerformanceSummarySchema = z
  .object({
    machineId: z.number().int().positive(),
    gpuName: z.string().max(120),
    ...gpuWorkloadProfileSchema.shape,
    medianTokensPerMinute: z.number().finite().positive().nullable(),
    sampleCount: z.number().int().nonnegative(),
    lastObservedAt: z.iso.datetime().nullable(),
    rankingEligible: z.boolean(),
  })
  .strict();

export const gpuPerformanceLookupResponseSchema = z
  .object({ summaries: z.array(gpuPerformanceSummarySchema) })
  .strict();

export function deriveTokensPerMinute(sample: {
  outputTokens: number;
  generationMs: number;
}): number {
  return (sample.outputTokens * 60_000) / sample.generationMs;
}

export type FailureReason = z.infer<typeof failureReasonSchema>;
export type GpuPerformanceSample = z.infer<typeof gpuPerformanceSampleSchema>;
export type GpuPerformanceSampleRecord = z.infer<typeof gpuPerformanceSampleRecordSchema>;
export type GpuWorkloadProfile = z.infer<typeof gpuWorkloadProfileSchema>;
export type GpuPerformanceSummary = z.infer<typeof gpuPerformanceSummarySchema>;
