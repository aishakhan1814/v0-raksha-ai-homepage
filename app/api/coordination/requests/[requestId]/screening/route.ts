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
  const outcome = typeof body?.outcome === "string" ? body.outcome.trim().toUpperCase() : "";
  const deferralReason = extractNonEmptyString(body?.deferralReason) || undefined;

  if (!donorId) {
    return Response.json({ success: false, error: "Missing required field: donorId" }, { status: 400 });
  }
  if (outcome !== "PASSED" && outcome !== "FAILED") {
    return Response.json(
      { success: false, error: "Invalid outcome. Must be 'PASSED' or 'FAILED'" },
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

    const updated = await engine.recordScreeningOutcome(
      requestId,
      donorId,
      outcome,
      {
        userId: authUserId,
        role: auth.user.role === "blood_centre" ? "blood_centre" : "coordinator",
        email: auth.user.email,
        organizationId: scope.orgId || undefined,
        orgId: scope.orgId || undefined,
        siteId: scope.siteId || undefined,
        ...(auth.user.isDemo === true ? { isDemo: true } : {}),
      },
      { deferralReason }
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
    const message = err?.message || "Failed to record screening outcome";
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
