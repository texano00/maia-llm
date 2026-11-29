import {
  DEFAULT_REPUTATION_URL,
  gpuPerformanceLookupResponseSchema,
  gpuPerformanceSampleSchema,
  gpuWorkloadProfileSchema,
  type GpuPerformanceSample,
  type GpuPerformanceSummary,
  type GpuWorkloadProfile,
} from "@maia/contracts";

export interface GpuPerformanceClientOptions {
  getBaseUrl?: () => string | undefined;
  getInternalToken?: () => string | undefined;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  cacheTtlMs?: number;
  now?: () => number;
  logger?: { warn(message: string, context?: Record<string, unknown>): void } | undefined;
}

interface CachedSummaries {
  at: number;
  summaries: GpuPerformanceSummary[];
}

export class GpuPerformanceClient {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, CachedSummaries>();
  private readonly inFlight = new Map<string, Promise<GpuPerformanceSummary[]>>();

  constructor(private readonly options: GpuPerformanceClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
    this.timeoutMs = options.timeoutMs ?? 4_000;
    this.cacheTtlMs = options.cacheTtlMs ?? 60_000;
    this.now = options.now ?? (() => Date.now());
  }

  async lookup(profile: GpuWorkloadProfile): Promise<GpuPerformanceSummary[]> {
    const parsedProfile = gpuWorkloadProfileSchema.safeParse(profile);
    if (!parsedProfile.success) {
      this.options.logger?.warn("GPU performance profile is invalid; ranking remains neutral");
      return [];
    }

    const key = JSON.stringify(parsedProfile.data);
    const cached = this.cache.get(key);
    if (cached && this.now() - cached.at < this.cacheTtlMs) {
      return cached.summaries;
    }

    const existing = this.inFlight.get(key);
    if (existing) {
      return existing;
    }

    const request = this.fetchSummaries(parsedProfile.data, key);
    this.inFlight.set(key, request);
    return request;
  }

  async submit(sample: GpuPerformanceSample): Promise<void> {
    const parsedSample = gpuPerformanceSampleSchema.safeParse(sample);
    if (!parsedSample.success) {
      this.options.logger?.warn("GPU performance sample is invalid; sample was not submitted");
      return;
    }

    const token = this.options.getInternalToken?.()?.trim();
    if (!token) {
      this.options.logger?.warn(
        "GPU performance submission is not configured; sample was not submitted",
      );
      return;
    }

    try {
      const base = this.options.getBaseUrl?.()?.trim() || DEFAULT_REPUTATION_URL;
      const url = new URL(`${base.replace(/\/+$/, "")}/api/v0/gpu-performance`);
      const response = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-maia-internal": token,
        },
        body: JSON.stringify(parsedSample.data),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) {
        throw new Error(`GPU performance submission returned HTTP ${response.status}`);
      }
    } catch (error) {
      this.options.logger?.warn("GPU performance submission failed; sample was not retained", {
        reason: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  private async fetchSummaries(
    profile: GpuWorkloadProfile,
    key: string,
  ): Promise<GpuPerformanceSummary[]> {
    try {
      const base = this.options.getBaseUrl?.()?.trim() || DEFAULT_REPUTATION_URL;
      const url = new URL(`${base.replace(/\/+$/, "")}/v1/gpu-performance`);
      for (const [dimension, value] of Object.entries(profile)) {
        url.searchParams.set(dimension, value);
      }

      const response = await this.fetchImpl(url, {
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) {
        throw new Error(`GPU performance lookup returned HTTP ${response.status}`);
      }

      const parsed = gpuPerformanceLookupResponseSchema.parse(await response.json());
      const summaries = parsed.summaries.filter(
        (summary) =>
          summary.modelType === profile.modelType &&
          summary.parameterBand === profile.parameterBand &&
          summary.runtime === profile.runtime &&
          summary.quantizationBand === profile.quantizationBand &&
          summary.contextBand === profile.contextBand,
      );
      this.cache.set(key, { at: this.now(), summaries });
      return summaries;
    } catch (error) {
      this.options.logger?.warn("GPU performance lookup unavailable; ranking remains neutral", {
        reason: error instanceof Error ? error.message : "unknown error",
      });
      this.cache.set(key, { at: this.now(), summaries: [] });
      return [];
    } finally {
      this.inFlight.delete(key);
    }
  }
}

export function buildGpuPerformanceSample(input: {
  machineId: number | null;
  gpuName: string;
  modelType: GpuWorkloadProfile["modelType"];
  parameterCount: number | null;
  runtime: GpuWorkloadProfile["runtime"];
  quantization: string | null;
  contextWindow: number | null;
  outputTokens: number;
  tokensReliable: boolean;
  generationMs: number;
  occurredAt: string;
}): GpuPerformanceSample | null {
  if (
    input.machineId === null ||
    !Number.isSafeInteger(input.machineId) ||
    input.machineId <= 0 ||
    input.tokensReliable !== true ||
    !Number.isSafeInteger(input.outputTokens) ||
    input.outputTokens <= 0 ||
    !Number.isSafeInteger(input.generationMs) ||
    input.generationMs <= 0
  ) {
    return null;
  }

  const profile = normalizeGpuWorkloadProfile({
    modelType: input.modelType,
    parameterCount: input.parameterCount,
    runtime: input.runtime,
    quantizationBand: normalizeGpuQuantizationBand(input.quantization),
    contextWindow: input.contextWindow,
  });
  const parsed = gpuPerformanceSampleSchema.safeParse({
    machineId: input.machineId,
    gpuName: input.gpuName,
    ...profile,
    outputTokens: input.outputTokens,
    generationMs: input.generationMs,
    occurredAt: input.occurredAt,
  });
  return parsed.success ? parsed.data : null;
}

export function normalizeGpuWorkloadProfile(input: {
  modelType: GpuWorkloadProfile["modelType"];
  parameterCount: number | null;
  runtime: GpuWorkloadProfile["runtime"];
  quantizationBand?: GpuWorkloadProfile["quantizationBand"];
  contextWindow: number | null;
}): GpuWorkloadProfile {
  const parsed = gpuWorkloadProfileSchema.parse({
    modelType: input.modelType,
    parameterBand: parameterBand(input.parameterCount),
    runtime: input.runtime,
    quantizationBand: input.quantizationBand ?? "unknown",
    contextBand: contextBand(input.contextWindow),
  });
  return parsed;
}

export function normalizeGpuQuantizationBand(
  value: string | null,
): GpuWorkloadProfile["quantizationBand"] {
  const normalized = value?.trim().toLowerCase();
  if (!normalized || normalized === "unknown") {
    return "unknown";
  }
  if (/^(?:f16|fp16|float16)$/.test(normalized)) {
    return "f16";
  }
  const match = normalized.match(/(?:^|[^a-z0-9])(q[234568])(?:_|$)/);
  switch (match?.[1]) {
    case "q2":
    case "q3":
    case "q4":
    case "q5":
    case "q6":
    case "q8":
      return match[1];
  }
  return "other";
}

function parameterBand(parameterCount: number | null): GpuWorkloadProfile["parameterBand"] {
  if (parameterCount === null || !Number.isFinite(parameterCount) || parameterCount <= 0) {
    return "unknown";
  }
  if (parameterCount <= 7_000_000_000) {
    return "0-7B";
  }
  if (parameterCount <= 14_000_000_000) {
    return "8-14B";
  }
  if (parameterCount <= 30_000_000_000) {
    return "15-30B";
  }
  if (parameterCount <= 70_000_000_000) {
    return "31-70B";
  }
  return ">70B";
}

function contextBand(contextWindow: number | null): GpuWorkloadProfile["contextBand"] {
  if (contextWindow === null || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return "unknown";
  }
  if (contextWindow <= 8_000) {
    return "<=8k";
  }
  if (contextWindow <= 32_000) {
    return "8-32k";
  }
  if (contextWindow <= 128_000) {
    return "32-128k";
  }
  return ">128k";
}
