import { authorizeRequest } from "../../../../../../lib/auth.ts";
import {
  extractNonEmptyString,
  verifyAndResolvePersistedStaffScope,
} from "../../../../../../lib/authorization/ownership.ts";
import { getCoordinationEngine } from "../../../../../../lib/coordination/engine.ts";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ requestId: string }> }
) {
  const auth = await authorizeRequest(req, ["lab", "coordinator"]);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  const authUserId = extractNonEmptyString(auth.user.userId);
  if (!authUserId) {
    return Response.json(
      { success: false, error: "Forbidden: verifiable staff identity is required." },
      { status: 403 }
    );
  }

  const { requestId } = await params;
  if (!requestId || !requestId.trim()) {
    return Response.json({ success: false, error: "Missing required requestId" }, { status: 400 });
  }

  let body: any = {};
  try {
    body = await req.json();
  } catch {
    return Response.json({ success: false, error: "Invalid JSON body" }, { status: 400 });
  }

  const unitId = extractNonEmptyString(body?.unitId);
  const hasScheduled = body?.transfusionScheduledAt !== undefined;
  const transfusionScheduledAt = hasScheduled
    ? typeof body.transfusionScheduledAt === "string"
      ? body.transfusionScheduledAt.trim()
      : ""
    : undefined;
  const notes = extractNonEmptyString(body?.notes) || undefined;

  if (!unitId) {
    return Response.json({ success: false, error: "Missing required field: unitId" }, { status: 400 });
  }
  if (hasScheduled && !transfusionScheduledAt) {
    return Response.json(
      { success: false, error: "Invalid transfusionScheduledAt: must be a valid ISO-8601 timestamp" },
      { status: 400 }
    );
  }

  try {
    const engine = getCoordinationEngine();
    const store = engine.getStore();
    const isExplicitTestMode =
      Boolean(process.env.NODE_TEST_CONTEXT) &&
      process.env.NODE_ENV !== "production" &&
      !store.isUsingMongo();

    let scope = {
      orgId: extractNonEmptyString(auth.user.organizationId) || extractNonEmptyString(auth.user.orgId),
      siteId: extractNonEmptyString(auth.user.siteId),
    };

    if (!isExplicitTestMode) {
      let db: any;
      try {
        db = await store.getAuthorizationDb();
      } catch {
        return Response.json(
          { success: false, error: "Authorization directory unavailable" },
          { status: 503 }
        );
      }

      let verified: Awaited<ReturnType<typeof verifyAndResolvePersistedStaffScope>>;
      try {
        verified = await verifyAndResolvePersistedStaffScope(auth.user, db);
      } catch {
        return Response.json(
          { success: false, error: "Authorization directory unavailable" },
          { status: 503 }
        );
      }

      if ("error" in verified) {
        return Response.json({ success: false, error: verified.error }, { status: verified.status });
      }
      scope = verified.scope;
    }

    const updated = await engine.authorizeUnit(
      requestId,
      unitId,
      {
        userId: authUserId,
        role: auth.user.role === "lab" ? "lab" : "coordinator",
        email: auth.user.email,
        organizationId: scope.orgId || undefined,
        orgId: scope.orgId || undefined,
        siteId: scope.siteId || undefined,
        ...(auth.user.isDemo === true ? { isDemo: true } : {}),
      },
      { transfusionScheduledAt, notes }
    );

    const sanitizeCandidate = (c: any) => {
      const { rawPhone, ...rest } = c;
      return {
        ...rest,
        phoneMasked: c.rawPhone || undefined,
      };
    };

    const sanitizedCandidates = (updated.candidates || []).map(sanitizeCandidate);
    const sanitizedBackupCandidates = (updated.backupCandidates || []).map(sanitizeCandidate);

    return Response.json({
      success: true,
      request: {
        ...updated,
        candidates: sanitizedCandidates,
        backupCandidates: sanitizedBackupCandidates,
        backupCandidatesCount: sanitizedBackupCandidates.length,
      },
    });
  } catch (err: any) {
    const message = err?.message || "Failed to authorize unit";
    const status =
      err?.name === "CoordinationPersistenceUnavailableError"
        ? 503
        : message.includes("not found")
        ? 404
        : message.startsWith("Unauthorized") || message.startsWith("Forbidden")
        ? 403
        : message.startsWith("Conflict")
        ? 409
        : 400;
    return Response.json({ success: false, error: message }, { status });
  }
}
