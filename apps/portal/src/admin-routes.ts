import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { adminSessionToken } from "./auth.js";
import type { SqlDatabase } from "./db/database.js";
import type { SnapshotService } from "./services/catalogue/snapshot-service.js";
import { UseCaseError, type UseCaseAdminService } from "./services/catalogue/use-case-admin.js";
import type { AdminAuthService } from "./services/portal-auth.js";
import type { GpuInsightsService } from "./services/gpu-insights-service.js";
import type { GpuReputationService } from "./services/gpu-reputation-service.js";
import {
  gpuContextBandSchema,
  gpuModelTypeSchema,
  gpuParameterBandSchema,
  gpuQuantizationBandSchema,
  gpuRuntimeSchema,
  gpuWorkloadProfileSchema,
} from "./gpu-insights-contract.js";
import {
  InternalApiError,
  capabilitySchema,
  type InternalAccountsApi
} from "./services/internal-client.js";

const useCaseSchema = z.object({
  title: z.string().min(3).max(120),
  description: z.string().min(10).max(2_000),
  imageUrl: z.string().max(300).nullish(),
  models: z.array(z.string().min(1).max(200)).min(1).max(50),
  enabled: z.boolean().optional()
});

const useCaseUpdateSchema = useCaseSchema.extend({ version: z.number().int().positive() });
const orderSchema = z.object({ ids: z.array(z.string().min(1)).min(1).max(200) });
const assetSchema = z.object({
  contentType: z.enum(["image/png", "image/jpeg", "image/webp"]),
  base64: z.string().min(1).max(4_000_000)
});
const gpuInsightsQuerySchema = z
  .object({
    machineId: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    days: z.coerce.number().int().min(1).max(365).default(30),
    modelType: gpuModelTypeSchema.optional(),
    parameterBand: gpuParameterBandSchema.optional(),
    runtime: gpuRuntimeSchema.optional(),
    quantizationBand: gpuQuantizationBandSchema.optional(),
    contextBand: gpuContextBandSchema.optional(),
  })
  .strict()
  .superRefine((query, context) => {
    const dimensions = [
      query.modelType,
      query.parameterBand,
      query.runtime,
      query.quantizationBand,
      query.contextBand,
    ];
    const supplied = dimensions.filter((value) => value !== undefined).length;
    if (supplied !== 0 && supplied !== dimensions.length) {
      context.addIssue({
        code: "custom",
        message: "All workload dimensions must be provided together.",
      });
    }
  });
const gpuMachineParamsSchema = z.object({
  machineId: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});

const capabilityChangeSchema = z
  .object({
    grant: capabilitySchema.optional(),
    revoke: capabilitySchema.optional(),
    confirm: z.boolean().optional()
  })
  .refine((value) => (value.grant === undefined) !== (value.revoke === undefined), {
    message: "Exactly one of grant or revoke is required"
  });

export interface AdminRouteOptions {
  admins: AdminAuthService;
  useCases: UseCaseAdminService;
  snapshot: SnapshotService;
  db: SqlDatabase;
  gpus: GpuReputationService;
  gpuInsights: GpuInsightsService;
  /** The product's internal API: accounts and capabilities live there. */
  internal: InternalAccountsApi;
  /** This portal build, e.g. `0.3.0`. */
  version?: string;
  now?: () => number;
}

/**
 * The backoffice API.
 *
 * Everything here is administrator-only: use-case curation, the forced catalogue
 * refresh, run history and the audit trail. The one public route is the uploaded
 * use-case image, which a client fetches to render a scenario card.
 */
export function registerAdminRoutes(app: FastifyInstance, options: AdminRouteOptions): void {
  const now = options.now ?? (() => Date.now());

  const requireAdmin = async (request: FastifyRequest): Promise<string | null> => {
    const token = adminSessionToken(request);
    if (!token) {
      return null;
    }

    const session = await options.admins.sessionFor(token);
    return session?.adminId ?? null;
  };

  const unauthorized = { error: "not_authenticated" } as const;

  app.get("/admin-api/gpu-insights", async (request, reply) => {
    if (!(await requireAdmin(request))) {
      return reply.status(401).send(unauthorized);
    }

    const parsed = gpuInsightsQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: "invalid_query" });
    }

    const { machineId, days, ...dimensions } = parsed.data;
    const profile =
      dimensions.modelType === undefined
        ? undefined
        : gpuWorkloadProfileSchema.parse(dimensions);

    return options.gpuInsights.list({
      ...(machineId === undefined ? {} : { machineId }),
      days,
      ...(profile === undefined ? {} : { profile }),
    });
  });

  app.post("/admin-api/gpu-insights/machines/:machineId/clear-quarantine", async (request, reply) => {
    const adminId = await requireAdmin(request);
    if (!adminId) {
      return reply.status(401).send(unauthorized);
    }

    const params = gpuMachineParamsSchema.safeParse(request.params);
    if (!params.success) {
      return reply.status(400).send({ error: "invalid_machine_id" });
    }

    const result = await options.gpus.clearQuarantine(params.data.machineId);
    if (!result) {
      return reply.status(404).send({ error: "not_found" });
    }
    if (!result.cleared) {
      return reply.status(409).send({ error: "not_quarantined" });
    }

    await options.db.execute(
      `INSERT INTO audit_entries (occurred_at, actor_kind, actor_id, action, target)
       VALUES (?, ?, ?, ?, ?)`,
      [
        new Date(now()).toISOString(),
        "admin",
        adminId,
        "gpu_quarantine_cleared",
        String(params.data.machineId),
      ],
    );

    return {
      machineId: result.machine.machineId,
      status: result.machine.status,
    };
  });

  // Which builds are running: this backoffice, and the product behind it. An
  // operator looking at a screen needs to know which release it came from, and
  // "the product is unreachable" must not hide the portal's own version.
  app.get("/admin-api/version", async (request, reply) => {
    if (!(await requireAdmin(request))) {
      return reply.status(401).send(unauthorized);
    }

    let product: { version: string; mode: string } | null = null;
    try {
      const info = await options.internal.productInfo();
      product = { version: info.version, mode: info.mode };
    } catch {
      // Rendered as "unreachable" rather than as an error page.
      product = null;
    }

    return {
      portal: options.version ?? "unknown",
      product,
      serverTime: new Date(now()).toISOString()
    };
  });

  // Releases by day and reason (feature 011). The product builds the projection;
  // the portal only forwards it, so no account, machine or model identifier is
  // ever assembled here.
  app.get("/admin-api/provisioning", async (request, reply) => {
    if (!(await requireAdmin(request))) {
      return reply.status(401).send(unauthorized);
    }

    const query = (request.query ?? {}) as Record<string, unknown>;
    try {
      const summary = await options.internal.provisioningSummary(
        clampNumber(query.days, 30, 1, 365)
      );
      return { summary, configured: true };
    } catch (error) {
      const failure = describeInternalFailure(error);
      return reply
        .status(failure.status)
        .send({ error: failure.error, configured: options.internal.configured });
    }
  });

  // One account in full. The projection is built by the product, which owns the
  // rows: the portal asks for it and renders it, so no rule about what may leave
  // the product lives here.
  app.get("/admin-api/accounts/:id", async (request, reply) => {
    if (!(await requireAdmin(request))) {
      return reply.status(401).send(unauthorized);
    }

    const query = (request.query ?? {}) as Record<string, unknown>;
    const accountId = (request.params as { id?: string }).id ?? "";

    try {
      const detail = await options.internal.accountDetail(accountId, {
        windowDays: clampNumber(query.windowDays, 30, 1, 365),
        limit: clampNumber(query.limit, 20, 1, 100),
        offset: clampNumber(query.offset, 0, 0, 100_000)
      });
      return { ...detail, configured: true, serverTime: new Date(now()).toISOString() };
    } catch (error) {
      const failure = describeInternalFailure(error);
      return reply
        .status(failure.status)
        .send({ error: failure.error, configured: options.internal.configured });
    }
  });

  // Accounts and capabilities are read from the product on every request rather
  // than cached here: the product remains the only authority on who may see what.
  app.get("/admin-api/accounts", async (request, reply) => {
    if (!(await requireAdmin(request))) {
      return reply.status(401).send(unauthorized);
    }

    const query = (request.query ?? {}) as Record<string, unknown>;
    const limit = clampNumber(query.limit, 50, 1, 200);
    const offset = clampNumber(query.offset, 0, 0, 100_000);
    const search = typeof query.query === "string" ? query.query.slice(0, 254) : undefined;

    try {
      const page = await options.internal.listAccounts({ limit, offset, ...(search ? { search } : {}) });
      return { ...page, configured: true, serverTime: new Date(now()).toISOString() };
    } catch (error) {
      const failure = describeInternalFailure(error);
      return reply
        .status(failure.status)
        .send({ error: failure.error, configured: options.internal.configured });
    }
  });

  app.post("/admin-api/accounts/:id/capabilities", async (request, reply) => {
    if (!(await requireAdmin(request))) {
      return reply.status(401).send(unauthorized);
    }

    const parsed = capabilityChangeSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "invalid_payload" });
    }

    const accountId = (request.params as { id?: string }).id ?? "";
    try {
      const updated = await options.internal.changeCapability(accountId, {
        ...(parsed.data.grant ? { grant: parsed.data.grant } : {}),
        ...(parsed.data.revoke ? { revoke: parsed.data.revoke } : {})
      });
      return { account: updated };
    } catch (error) {
      const failure = describeInternalFailure(error);
      return reply.status(failure.status).send({ error: failure.error });
    }
  });

  const fail = (error: unknown, reply: FastifyReply) => {
    if (error instanceof UseCaseError) {
      const status = error.code === "NOT_FOUND" ? 404 : error.code === "CONFLICT" ? 409 : 400;
      return reply.status(status).send({ error: error.code.toLowerCase(), message: error.message });
    }

    throw error;
  };

  app.get("/v1/admin/use-cases", async (request, reply) => {
    if (!(await requireAdmin(request))) {
      return reply.status(401).send(unauthorized);
    }

    return { useCases: await options.useCases.list(true), serverTime: new Date(now()).toISOString() };
  });

  app.post("/v1/admin/use-cases", async (request, reply) => {
    const adminId = await requireAdmin(request);
    if (!adminId) {
      return reply.status(401).send(unauthorized);
    }

    const parsed = useCaseSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "invalid_payload", message: parsed.error.issues[0]?.message });
    }

    try {
      const view = await options.useCases.create(parsed.data, adminId);
      return reply.status(201).send(view);
    } catch (error) {
      return fail(error, reply);
    }
  });

  app.put("/v1/admin/use-cases/order", async (request, reply) => {
    const adminId = await requireAdmin(request);
    if (!adminId) {
      return reply.status(401).send(unauthorized);
    }

    const parsed = orderSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "invalid_payload" });
    }

    return { useCases: await options.useCases.reorder(parsed.data.ids, adminId) };
  });

  app.put("/v1/admin/use-cases/:id", async (request, reply) => {
    const adminId = await requireAdmin(request);
    if (!adminId) {
      return reply.status(401).send(unauthorized);
    }

    const parsed = useCaseUpdateSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "invalid_payload", message: parsed.error.issues[0]?.message });
    }

    try {
      const id = (request.params as { id?: string }).id ?? "";
      return await options.useCases.update(id, parsed.data, adminId);
    } catch (error) {
      return fail(error, reply);
    }
  });

  app.delete("/v1/admin/use-cases/:id", async (request, reply) => {
    const adminId = await requireAdmin(request);
    if (!adminId) {
      return reply.status(401).send(unauthorized);
    }

    const id = (request.params as { id?: string }).id ?? "";
    const removed = await options.useCases.remove(id, adminId);

    return removed ? reply.status(204).send() : reply.status(404).send({ error: "unknown_use_case" });
  });

  app.post("/v1/admin/assets", async (request, reply) => {
    if (!(await requireAdmin(request))) {
      return reply.status(401).send(unauthorized);
    }

    const parsed = assetSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "invalid_payload" });
    }

    try {
      return await options.useCases.saveAsset(parsed.data);
    } catch (error) {
      return fail(error, reply);
    }
  });

  // Public: scenario cards load their image from the product.
  app.get("/assets/:name", async (request, reply) => {
    const name = (request.params as { name?: string }).name ?? "";
    const asset = await options.useCases.readAsset(name);

    if (!asset) {
      return reply.status(404).send({ error: "unknown_asset" });
    }

    reply.header("content-type", asset.contentType);
    reply.header("cache-control", "public, max-age=86400, immutable");
    return reply.send(asset.bytes);
  });

  app.post("/v1/admin/catalogue/refresh", async (request, reply) => {
    if (!(await requireAdmin(request))) {
      return reply.status(401).send(unauthorized);
    }

    const run = await options.snapshot.refresh("manual");
    if (run.outcome === "already-running") {
      return reply.status(409).send({ error: "refresh_in_progress" });
    }

    return reply.status(run.outcome === "success" ? 202 : 500).send(run);
  });

  app.get("/v1/admin/catalogue", async (request, reply) => {
    if (!(await requireAdmin(request))) {
      return reply.status(401).send(unauthorized);
    }

    const current = await options.snapshot.current();
    const runs = await options.snapshot.listRuns(10);

    return {
      snapshot: current?.snapshot ?? null,
      ageMinutes: current
        ? Math.max(0, Math.round((now() - Date.parse(current.snapshot.refreshedAt)) / 60_000))
        : null,
      runs,
      serverTime: new Date(now()).toISOString()
    };
  });

  app.get("/v1/admin/catalogue/runs", async (request, reply) => {
    if (!(await requireAdmin(request))) {
      return reply.status(401).send(unauthorized);
    }

    const query = (request.query ?? {}) as Record<string, unknown>;
    const raw = Number(query.limit ?? 20);
    const limit = Number.isFinite(raw) ? Math.min(Math.max(Math.trunc(raw), 1), 100) : 20;

    return { runs: await options.snapshot.listRuns(limit) };
  });

  app.get("/v1/admin/audit", async (request, reply) => {
    if (!(await requireAdmin(request))) {
      return reply.status(401).send(unauthorized);
    }

    const query = (request.query ?? {}) as Record<string, unknown>;
    const raw = Number(query.limit ?? 50);
    const limit = Number.isFinite(raw) ? Math.min(Math.max(Math.trunc(raw), 1), 200) : 50;

    const rows = (await options.db.query(
      `SELECT occurred_at, actor_kind, actor_id, action, target
         FROM audit_entries ORDER BY occurred_at DESC, id DESC LIMIT ?`,
      [limit]
    )) as unknown as Array<Record<string, unknown>>;

    return {
      entries: rows.map((row) => ({
        occurredAt: String(row.occurred_at),
        actorKind: String(row.actor_kind),
        actorId: row.actor_id === null ? null : String(row.actor_id),
        action: String(row.action),
        target: row.target === null ? null : String(row.target)
      }))
    };
  });
}

function clampNumber(raw: unknown, fallback: number, min: number, max: number): number {
  const value = Number(raw);
  return Number.isFinite(value) ? Math.min(Math.max(Math.trunc(value), min), max) : fallback;
}

/** One translation for every internal failure the accounts view can hit. */
function describeInternalFailure(error: unknown): { status: number; error: string } {
  if (error instanceof InternalApiError) {
    if (error.status === 409) {
      return { status: 409, error: "last-operator" };
    }

    if (error.status === 404) {
      return { status: 404, error: "not_found" };
    }
  }

  return { status: 503, error: "unavailable" };
}
