import crypto from "crypto";
import { authorizeCoordinator } from "../../../../lib/auth.ts";
import {
  getTodayUtcIsoDate,
  getTransfusionCycleService,
} from "../../../../lib/coordination/cycles.ts";
import type { ActorContext } from "../../../../lib/coordination/engine.ts";
import { CoordinationPersistenceUnavailableError } from "../../../../lib/coordination/store.ts";

function verifyCronSecret(req: Request): { ok: true } | { ok: false; status: 401 | 500; error: string } {
  const configuredSecret = process.env.CRON_SECRET?.trim();
  if (!configuredSecret) {
    return {
      ok: false,
      status: 500,
      error: "Cron authentication is not configured (missing CRON_SECRET)",
    };
  }

  const authHeader = req.headers.get("authorization") || "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) {
    return { ok: false, status: 401, error: "Authentication required" };
  }

  const provided = authHeader.substring(7).trim();
  const expectedBuf = Buffer.from(configuredSecret, "utf8");
  const providedBuf = Buffer.from(provided, "utf8");

  if (
    expectedBuf.length !== providedBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, providedBuf)
  ) {
    return { ok: false, status: 401, error: "Invalid cron secret" };
  }

  return { ok: true };
}

async function runTransfusionCycleCron(options: {
  actor?: ActorContext;
  asOfDate?: string;
  windowDays?: number;
}) {
  const asOfDate = options.asOfDate || getTodayUtcIsoDate();
  const windowDays = options.windowDays === undefined ? 7 : options.windowDays;
  const service = getTransfusionCycleService();

  const rawResults = await service.draftDueCycles({
    asOfDate,
    windowDays,
    actor: options.actor,
    strictHospitalVerification: true,
  });

  let created = 0;
  let existingPreserved = 0;
  let skipped = 0;
  let failed = 0;

  const sanitizedResults = rawResults.map((r) => {
    if (r.outcome === "CREATED") created += 1;
    else if (r.outcome === "EXISTING_PRESERVED") existingPreserved += 1;
    else if (r.outcome === "FAILED") failed += 1;
    else skipped += 1;

    return {
      cycleId: r.cycleId,
      dueDate: r.dueDate,
      requestId: r.requestId,
      outcome: r.outcome,
    };
  });

  return Response.json({
    success: true,
    asOfDate,
    windowDays,
    summary: {
      processed: rawResults.length,
      created,
      existingPreserved,
      skipped,
      failed,
    },
    results: sanitizedResults,
  });
}

export async function GET(req: Request) {
  const cronAuth = verifyCronSecret(req);
  if (!cronAuth.ok) {
    return Response.json(
      { success: false, error: cronAuth.error },
      { status: cronAuth.status }
    );
  }

  try {
    return await runTransfusionCycleCron({});
  } catch (err: any) {
    const status = err instanceof CoordinationPersistenceUnavailableError ? 503 : 500;
    return Response.json(
      { success: false, error: err?.message || "Failed to process recurring transfusion cycles" },
      { status }
    );
  }
}

export async function POST(req: Request) {
  const cronAuth = verifyCronSecret(req);
  let actor: ActorContext | undefined;

  if (!cronAuth.ok) {
    const coordAuth = await authorizeCoordinator(req);
    if (coordAuth.errorResponse) {
      if (cronAuth.status === 500 && (req.headers.get("authorization") || "").toLowerCase().startsWith("bearer ")) {
        return Response.json(
          { success: false, error: cronAuth.error },
          { status: 500 }
        );
      }
      return coordAuth.errorResponse;
    }
    const orgId =
      typeof coordAuth.user.organizationId === "string" && coordAuth.user.organizationId.trim()
        ? coordAuth.user.organizationId.trim()
        : typeof coordAuth.user.orgId === "string" && coordAuth.user.orgId.trim()
          ? coordAuth.user.orgId.trim()
          : undefined;
    const siteId =
      typeof coordAuth.user.siteId === "string" && coordAuth.user.siteId.trim()
        ? coordAuth.user.siteId.trim()
        : undefined;

    if (!orgId && !siteId) {
      return Response.json(
        { success: false, error: "Forbidden: Coordinator must have verified organization or site scope" },
        { status: 403 }
      );
    }

    actor = {
      userId: coordAuth.user.userId,
      role: "coordinator",
      email: coordAuth.user.email,
      ...(orgId ? { organizationId: orgId, orgId } : {}),
      ...(siteId ? { siteId } : {}),
    };
  }

  let body: any = {};
  try {
    const text = await req.text();
    if (text.trim()) {
      body = JSON.parse(text);
    }
  } catch {
    return Response.json({ success: false, error: "Invalid JSON body" }, { status: 400 });
  }

  if (body && (typeof body !== "object" || Array.isArray(body))) {
    return Response.json({ success: false, error: "Request body must be a JSON object" }, { status: 400 });
  }

  const asOfDate = typeof body?.asOfDate === "string" ? body.asOfDate.trim() : undefined;
  const windowDays = body?.windowDays !== undefined ? Number(body.windowDays) : undefined;

  try {
    return await runTransfusionCycleCron({ actor, asOfDate, windowDays });
  } catch (err: any) {
    const message = err?.message || "Failed to process recurring transfusion cycles";
    const status =
      err instanceof CoordinationPersistenceUnavailableError
        ? 503
        : message.startsWith("Unauthorized")
          ? 403
          : message.startsWith("Invalid")
            ? 400
            : 500;
    return Response.json({ success: false, error: message }, { status });
  }
}
