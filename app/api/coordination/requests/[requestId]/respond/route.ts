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
  const auth = await authorizeRequest(req, ["donor", "coordinator"]);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  const authUserId = extractNonEmptyString(auth.user.userId);
  if (!authUserId) {
    return Response.json(
      { success: false, error: "Forbidden: verifiable user identity is required" },
      { status: 403 }
    );
  }

  const { requestId } = await params;
  let body: any = {};
  try {
    body = await req.json();
  } catch {
    return Response.json({ success: false, error: "Invalid JSON body" }, { status: 400 });
  }

  const { donorId, response, notes, channel, isSimulated } = body || {};
  if (response !== "ACCEPTED" && response !== "DECLINED") {
    return Response.json(
      { success: false, error: "Valid response ('ACCEPTED' | 'DECLINED') is required" },
      { status: 400 }
    );
  }

  let effectiveDonorId = extractNonEmptyString(donorId) || "";
  if (auth.user.role === "donor") {
    if (effectiveDonorId && effectiveDonorId !== authUserId) {
      return Response.json(
        { success: false, error: "Forbidden: donor cannot respond on behalf of another donor" },
        { status: 403 }
      );
    }
    effectiveDonorId = authUserId;
  } else {
    if (!effectiveDonorId) {
      return Response.json(
        { success: false, error: "donorId and valid response ('ACCEPTED' | 'DECLINED') are required" },
        { status: 400 }
      );
    }
    if (process.env.NODE_ENV === "production" && isSimulated !== false) {
      return Response.json(
        { success: false, error: "Forbidden: simulated donor responses are disabled in production" },
        { status: 403 }
      );
    }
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

    if (auth.user.role === "coordinator" && !isExplicitTestMode) {
      const db = await store.getAuthorizationDb();
      const verified = await verifyAndResolvePersistedStaffScope(auth.user, db);
      if ("error" in verified) {
        return Response.json({ success: false, error: verified.error }, { status: verified.status });
      }
      scope = verified.scope;
    }

    const updated = await engine.recordDonorResponse(
      requestId,
      effectiveDonorId,
      response,
      {
        userId: authUserId,
        role: auth.user.role === "donor" ? "donor" : "coordinator",
        email: auth.user.email,
        organizationId: scope.orgId || undefined,
        orgId: scope.orgId || undefined,
        siteId: scope.siteId || undefined,
        ...(auth.user.isDemo === true ? { isDemo: true } : {}),
        ...(auth.user.isSynthetic === true ? { isSynthetic: true } : {}),
      },
      {
        notes: typeof notes === "string" ? notes : undefined,
        channel: auth.user.role === "donor" ? "PORTAL" : (channel || "SIMULATED"),
        isSimulated:
          auth.user.role === "donor"
            ? Boolean(auth.user.isDemo)
            : isSimulated !== undefined
            ? Boolean(isSimulated)
            : true,
      }
    );

    const responseData =
      auth.user.role === "donor"
        ? {
            success: true,
            message: `Donor response '${response}' recorded successfully`,
            currentStatus: updated.status,
            acceptedCount: updated.acceptedDonorsCount,
            requiredCount: updated.requiredDonors,
            donorStatus:
              updated.candidates.find((c) => c.donorId === effectiveDonorId)?.responseStatus || response,
          }
        : {
            success: true,
            message: `Donor response '${response}' recorded successfully`,
            currentStatus: updated.status,
            acceptedCount: updated.acceptedDonorsCount,
            requiredCount: updated.requiredDonors,
            request: updated,
          };

    return Response.json(responseData);
  } catch (err: any) {
    const message = err?.message || "Failed to record donor response";
    const status = message.startsWith("Unauthorized") || message.startsWith("Forbidden")
      ? 403
      : message.includes("not found")
      ? 404
      : 400;
    return Response.json(
      { success: false, error: message },
      { status }
    );
  }
}
