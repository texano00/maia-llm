import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { baseConfig } from "../../src/config.js";
import { createAppContext, type AppContext } from "../../src/context.js";
import { buildServer } from "../../src/server.js";

const MACHINE_ID = 63158824;

describe("GPU insights admin API", () => {
  let directory: string;
  let context: AppContext;
  let server: Awaited<ReturnType<typeof buildServer>>;
  let cookie: string;

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), "maia-gpu-insights-"));
    context = await createAppContext({
      config: baseConfig({
        databaseFile: join(directory, "maia.sqlite"),
        legacyReputationFile: null,
        portalTokenSecret: "admin-test-secret",
        requireClientAuth: false,
        adminEmail: "operator@maia.test",
        adminPassword: "correct horse",
      }),
    });
    server = await buildServer({ context });
    const signIn = await server.inject({
      method: "POST",
      url: "/v1/admin/session",
      payload: { email: "operator@maia.test", password: "correct horse" },
    });
    cookie = String(signIn.headers["set-cookie"]).split(";")[0] ?? "";
    await context.gpus.report(MACHINE_ID, {
      outcome: "failure",
      gpuName: "RTX 3090",
      failureReason: "not_running_timeout",
      elapsedMs: 900_000,
    });
  });

  afterEach(async () => {
    await server.close();
    await context.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("denies anonymous insight and quarantine requests without exposing machine data", async () => {
    const insights = await server.inject({
      method: "GET",
      url: `/admin-api/gpu-insights?machineId=${MACHINE_ID}`,
    });
    const clear = await server.inject({
      method: "POST",
      url: `/admin-api/gpu-insights/machines/${MACHINE_ID}/clear-quarantine`,
    });

    expect(insights.statusCode).toBe(401);
    expect(insights.json()).toEqual({ error: "not_authenticated" });
    expect(clear.statusCode).toBe(401);
    expect(clear.json()).toEqual({ error: "not_authenticated" });
  });

  it("validates bounded filters and returns normalized privacy-safe machine history", async () => {
    await context.db.execute("UPDATE gpu_reports SET error = ? WHERE machine_id = ?", [
      "legacy raw failure text",
      MACHINE_ID,
    ]);

    const invalid = await server.inject({
      method: "GET",
      url: `/admin-api/gpu-insights?machineId=${MACHINE_ID}&days=366`,
      headers: { cookie },
    });
    expect(invalid.statusCode).toBe(400);

    const partialProfile = await server.inject({
      method: "GET",
      url: `/admin-api/gpu-insights?machineId=${MACHINE_ID}&modelType=text`,
      headers: { cookie },
    });
    expect(partialProfile.statusCode).toBe(400);

    const response = await server.inject({
      method: "GET",
      url: `/admin-api/gpu-insights?machineId=${MACHINE_ID}&days=30`,
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      machines: Array<{
        machineId: number;
        status: string;
        quarantined: boolean;
        reports: Array<{ outcome: string; failureReason: string; elapsedMs: number }>;
        performanceSummaries: unknown[];
      }>;
    };
    expect(body.machines).toEqual([
      expect.objectContaining({
        machineId: MACHINE_ID,
        status: "unstable",
        quarantined: true,
        reports: [
          expect.objectContaining({
            outcome: "failure",
            failureReason: "not_running_timeout",
            elapsedMs: 900_000,
          }),
        ],
        performanceSummaries: [],
      }),
    ]);
    expect(response.body).not.toContain("legacy raw failure text");
    for (const privateField of [
      "lastError",
      "error",
      "accountId",
      "sessionId",
      "installId",
      "conversationId",
      "address",
      "prompt",
      "response",
    ]) {
      expect(response.body).not.toContain(`"${privateField}"`);
    }

    for (let index = 0; index < 5; index += 1) {
      await context.gpuPerformance.ingest({
        machineId: MACHINE_ID,
        gpuName: "RTX 3090",
        modelType: "text",
        parameterBand: "8-14B",
        runtime: "llamacpp",
        quantizationBand: "q4",
        contextBand: "32-128k",
        outputTokens: 100,
        generationMs: 60_000,
        occurredAt: new Date().toISOString(),
      });
    }

    const withPerformance = await server.inject({
      method: "GET",
      url:
        `/admin-api/gpu-insights?machineId=${MACHINE_ID}&days=30` +
        "&modelType=text&parameterBand=8-14B&runtime=llamacpp&quantizationBand=q4&contextBand=32-128k",
      headers: { cookie },
    });
    expect(withPerformance.statusCode).toBe(200);
    expect(withPerformance.json().machines[0].performanceSummaries).toContainEqual(
      expect.objectContaining({
        medianTokensPerMinute: 100,
        sampleCount: 5,
        rankingEligible: true,
      }),
    );
  });

  it("clears quarantine without inventing success and records an admin audit action", async () => {
    const clear = await server.inject({
      method: "POST",
      url: `/admin-api/gpu-insights/machines/${MACHINE_ID}/clear-quarantine`,
      headers: { cookie },
    });

    expect(clear.statusCode).toBe(200);
    expect(clear.json()).toMatchObject({ machineId: MACHINE_ID, status: "unknown" });
    const machine = await context.gpus.get(MACHINE_ID);
    expect(machine).toMatchObject({ status: "unknown", successes: 0, failures: 1 });
    expect(machine?.lastSuccessAt).toBeNull();

    const audit = await server.inject({
      method: "GET",
      url: "/v1/admin/audit?limit=100",
      headers: { cookie },
    });
    expect(audit.json().entries).toContainEqual(
      expect.objectContaining({
        action: "gpu_quarantine_cleared",
        target: String(MACHINE_ID),
      }),
    );
  });
});
