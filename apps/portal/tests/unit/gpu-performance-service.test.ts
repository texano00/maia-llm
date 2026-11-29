import { afterEach, describe, expect, it } from "vitest";
import { migrate } from "../../src/db/migrate";
import { migrations } from "../../src/db/migrations/index";
import { openSqliteDatabase } from "../../src/db/sqlite";
import { createGpuPerformanceRepository } from "../../src/repositories/gpu-performance";
import { GpuPerformanceService } from "../../src/services/gpu-performance-service";

const NOW = Date.parse("2026-11-29T12:00:00.000Z");
const PROFILE = {
  modelType: "text",
  parameterBand: "8-14B",
  runtime: "llamacpp",
  quantizationBand: "q4",
  contextBand: "8-32k",
} as const;

describe("GPU performance summaries", () => {
  let database: ReturnType<typeof openSqliteDatabase> | null = null;

  afterEach(async () => {
    await database?.close();
    database = null;
  });

  it("groups matching workload samples and ranks only five recent valid measurements", async () => {
    database = openSqliteDatabase({ file: ":memory:" });
    await migrate(database, migrations);
    const service = new GpuPerformanceService({
      repository: createGpuPerformanceRepository(database),
      now: () => NOW,
    });

    const record = (
      machineId: number,
      outputTokens: number,
      occurredAt: string,
      profile = PROFILE,
    ) =>
      service.ingest({
        machineId,
        gpuName: machineId === 63158824 ? "RTX 3090" : "L40S",
        ...profile,
        outputTokens,
        generationMs: 60_000,
        occurredAt,
      });

    for (const [index, rate] of [10, 20, 30, 40, 50].entries()) {
      await record(
        63158824,
        rate,
        new Date(NOW - (29 - index * 6) * 24 * 60 * 60_000).toISOString(),
      );
    }
    await record(63158825, 100, new Date(NOW - 2 * 24 * 60 * 60_000).toISOString());
    await record(63158825, 200, new Date(NOW - 24 * 60 * 60_000).toISOString());
    for (const [index, rate] of [60, 70, 80, 90, 100].entries()) {
      await record(63158826, rate, new Date(NOW - (35 + index) * 24 * 60 * 60_000).toISOString());
    }
    await record(63158827, 999, new Date(NOW - 24 * 60 * 60_000).toISOString(), {
      ...PROFILE,
      quantizationBand: "q8",
    });

    const summaries = await service.summarize(PROFILE);

    expect(summaries).toEqual([
      expect.objectContaining({
        machineId: 63158824,
        medianTokensPerMinute: 30,
        sampleCount: 5,
        rankingEligible: true,
        lastObservedAt: new Date(NOW - 5 * 24 * 60 * 60_000).toISOString(),
      }),
      expect.objectContaining({
        machineId: 63158825,
        medianTokensPerMinute: 150,
        sampleCount: 2,
        rankingEligible: false,
      }),
    ]);
    expect(summaries.some((summary) => summary.machineId === 63158826)).toBe(false);

    expect(
      (await service.summarize({ ...PROFILE, quantizationBand: "q8" })).map(
        (summary) => summary.machineId,
      ),
    ).toEqual([63158827]);
  });

  it("rejects malformed or privacy-sensitive samples", async () => {
    database = openSqliteDatabase({ file: ":memory:" });
    await migrate(database, migrations);
    const service = new GpuPerformanceService({
      repository: createGpuPerformanceRepository(database),
      now: () => NOW,
    });

    await expect(
      service.ingest({
        machineId: 1,
        gpuName: "RTX 3090",
        ...PROFILE,
        outputTokens: 10,
        generationMs: 1000,
        occurredAt: new Date(NOW).toISOString(),
        prompt: "must not be stored",
      }),
    ).rejects.toMatchObject({ status: 400 });
    const count = await database.query<{ total: number }>(
      "SELECT COUNT(*) AS total FROM gpu_performance_samples",
    );
    expect(Number(count[0]?.total)).toBe(0);
  });

  it("enforces integer counters at the persistence boundary", async () => {
    database = openSqliteDatabase({ file: ":memory:" });
    await migrate(database, migrations);

    await expect(
      database.execute(
        `INSERT INTO gpu_performance_samples
          (machine_id, gpu_name, model_type, parameter_band, runtime, quantization_band,
           context_band, output_tokens, generation_ms, tokens_per_minute, occurred_at, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          1.5,
          "RTX 3090",
          PROFILE.modelType,
          PROFILE.parameterBand,
          PROFILE.runtime,
          PROFILE.quantizationBand,
          PROFILE.contextBand,
          10,
          1_000,
          600,
          new Date(NOW).toISOString(),
          new Date(NOW).toISOString(),
        ],
      ),
    ).rejects.toThrow();
  });
});
