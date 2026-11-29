import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { baseConfig } from "../../src/config.js";
import { createAppContext } from "../../src/context.js";
import { buildServer } from "../../src/server.js";

const INTERNAL_TOKEN = "test-service-token";
const SAMPLE = {
  machineId: 63158824,
  gpuName: "RTX 3090",
  modelType: "text",
  parameterBand: "8-14B",
  runtime: "llamacpp",
  quantizationBand: "q4",
  contextBand: "8-32k",
  outputTokens: 120,
  generationMs: 60_000,
  occurredAt: "2026-11-29T12:15:00.000Z",
};

describe("GPU performance ingestion", () => {
  const cleanups: Array<() => Promise<void>> = [];
  let now: number;

  beforeEach(() => {
    now = Date.parse("2026-11-29T12:30:00.000Z");
  });

  afterEach(async () => {
    await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
  });

  async function createApp() {
    const config = baseConfig({
      databaseFile: ":memory:",
      requireClientAuth: false,
      usageEnabled: false,
      internalToken: INTERNAL_TOKEN,
    });
    const context = await createAppContext({ config, now: () => now });
    const app = await buildServer({ context });
    cleanups.push(async () => {
      await app.close();
      await context.close();
    });
    return { app, context };
  }

  it("requires the internal service token and rejects extra identity fields", async () => {
    const { app, context } = await createApp();

    const missingToken = await app.inject({
      method: "POST",
      url: "/api/v0/gpu-performance",
      payload: SAMPLE,
    });
    const invalidToken = await app.inject({
      method: "POST",
      url: "/api/v0/gpu-performance",
      headers: { "x-maia-internal": "wrong" },
      payload: SAMPLE,
    });
    const withIdentity = await app.inject({
      method: "POST",
      url: "/api/v0/gpu-performance",
      headers: { "x-maia-internal": INTERNAL_TOKEN },
      payload: { ...SAMPLE, sessionId: "private-session" },
    });

    expect(missingToken.statusCode).toBe(401);
    expect(invalidToken.statusCode).toBe(401);
    expect(withIdentity.statusCode).toBe(400);
    const rows = await context.db.query<{ total: number }>(
      "SELECT COUNT(*) AS total FROM gpu_performance_samples",
    );
    expect(Number(rows[0]?.total)).toBe(0);
  });

  it("stores only normalized fields and retains samples beyond the ranking window", async () => {
    const { app, context } = await createApp();
    const accepted = await app.inject({
      method: "POST",
      url: "/api/v0/gpu-performance",
      headers: {
        "x-maia-internal": INTERNAL_TOKEN,
        "x-forwarded-for": "203.0.113.9",
      },
      payload: SAMPLE,
    });

    expect(accepted.statusCode).toBe(202);
    const columns = await context.db.query<{ name: string }>(
      "PRAGMA table_info(gpu_performance_samples)",
    );
    expect(columns.map((column) => column.name)).not.toContain("source_address");
    expect(columns.map((column) => column.name)).not.toContain("session_id");
    expect(columns.map((column) => column.name)).not.toContain("account_id");

    now += 365 * 24 * 60 * 60_000;
    const rows = await context.db.query<{ tokens_per_minute: number; occurred_at: string }>(
      "SELECT tokens_per_minute, occurred_at FROM gpu_performance_samples",
    );
    expect(rows).toEqual([
      {
        tokens_per_minute: 120,
        occurred_at: SAMPLE.occurredAt,
      },
    ]);
  });
});
