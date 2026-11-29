import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "../../src/db/migrate";
import { migrations } from "../../src/db/migrations/index";
import { openSqliteDatabase } from "../../src/db/sqlite";
import { createGpuReputationRepository } from "../../src/repositories/gpu-reputation";
import { GpuReputationService } from "../../src/services/gpu-reputation-service";

describe("GPU reliability migration", () => {
  let directory: string | null = null;
  let database: Awaited<ReturnType<typeof openSqliteDatabase>> | null = null;

  afterEach(async () => {
    await database?.close();
    database = null;
    if (directory) {
      rmSync(directory, { recursive: true, force: true });
      directory = null;
    }
  });

  it("clears legacy error text and retains normalized failure metadata", async () => {
    directory = mkdtempSync(join(tmpdir(), "maia-gpu-reliability-"));
    database = openSqliteDatabase({ file: join(directory, "maia.sqlite") });
    await migrate(database, migrations.slice(0, 5));

    await database.execute(
      `INSERT INTO gpu_machines
       (machine_id, gpu_name, status, successes, failures, last_success_at,
        last_failure_at, last_error, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        63158824,
        "RTX 3090",
        "unstable",
        0,
        1,
        null,
        "2026-11-29T11:00:00.000Z",
        "private old detail",
        "2026-11-29T11:00:00.000Z",
      ],
    );
    await database.execute(
      `INSERT INTO gpu_reports (machine_id, outcome, gpu_name, offer_id, error, reported_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [63158824, "failure", "RTX 3090", 44, "private old report", "2026-11-29T11:00:00.000Z"],
    );

    await migrate(database, migrations);

    const machine = await database.query<{ last_error: string | null }>(
      "SELECT last_error FROM gpu_machines WHERE machine_id = ?",
      [63158824],
    );
    const oldReport = await database.query<{
      error: string | null;
      failure_reason: string | null;
      elapsed_ms: number | null;
    }>(
      "SELECT error, failure_reason, elapsed_ms FROM gpu_reports WHERE machine_id = ?",
      [63158824],
    );

    expect(machine[0]?.last_error).toBeNull();
    expect(oldReport[0]).toEqual({ error: null, failure_reason: null, elapsed_ms: null });

    const service = new GpuReputationService({
      repository: createGpuReputationRepository(database),
      now: () => Date.parse("2026-11-29T12:00:00.000Z"),
    });
    await service.report(63158824, {
      outcome: "failure",
      gpuName: "RTX 3090",
      failureReason: "not_running_timeout",
      elapsedMs: 900_000,
    });

    const recent = await database.query<{
      error: string | null;
      failure_reason: string | null;
      elapsed_ms: number | null;
    }>(
      `SELECT error, failure_reason, elapsed_ms FROM gpu_reports
       WHERE machine_id = ? ORDER BY id DESC LIMIT 1`,
      [63158824],
    );
    expect(recent[0]).toEqual({
      error: null,
      failure_reason: "not_running_timeout",
      elapsed_ms: 900_000,
    });
    expect((await service.get(63158824))?.lastError).toBeNull();
  });
});
