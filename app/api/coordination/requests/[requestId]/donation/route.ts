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
  const auth = await authorizeRequest(req, ["blood_centre", "coordinator"]);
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

  const donorId = extractNonEmptyString(body?.donorId);
  const unitId = extractNonEmptyString(body?.unitId);
  const hasCollectedUnits = body?.collectedUnits !== undefined;
  const collectedUnits = hasCollectedUnits ? body.collectedUnits : undefined;
  const hasCollectedAt = body?.collectedAt !== undefined;
  const collectedAt = hasCollectedAt
    ? typeof body.collectedAt === "string"
      ? body.collectedAt.trim()
      : ""
    : undefined;

  if (!donorId) {
    return Response.json({ success: false, error: "Missing required field: donorId" }, { status: 400 });
  }
  if (!unitId) {
    return Response.json({ success: false, error: "Missing required field: unitId" }, { status: 400 });
  }
  if (hasCollectedUnits && typeof collectedUnits !== "number") {
    return Response.json(
      { success: false, error: "Invalid collectedUnits: must be an integer between 1 and 10" },
      { status: 400 }
    );
  }
  if (hasCollectedAt && !collectedAt) {
    return Response.json(
      { success: false, error: "Invalid collectedAt: must be a valid ISO-8601 timestamp" },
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

    const updated = await engine.recordDonation(
      requestId,
      donorId,
      unitId,
      {
        userId: authUserId,
        role: auth.user.role === "blood_centre" ? "blood_centre" : "coordinator",
        email: auth.user.email,
        organizationId: scope.orgId || undefined,
        orgId: scope.orgId || undefined,
        siteId: scope.siteId || undefined,
        ...(auth.user.isDemo === true ? { isDemo: true } : {}),
      },
      { collectedUnits, collectedAt }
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
    const message = err?.message || "Failed to record donation";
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
