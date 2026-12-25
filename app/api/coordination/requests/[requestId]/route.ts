import { authorizeRequest } from "../../../../../lib/auth.ts";
import {
  extractNonEmptyString,
  extractScope,
  isCoordinatorScopeAuthorized,
  resolveCoordinatorScope,
  verifyAndResolvePersistedStaffScope,
} from "../../../../../lib/authorization/ownership.ts";
import { getCoordinationEngine } from "../../../../../lib/coordination/engine.ts";
import { getPersistentDb } from "../../../../../lib/mongodb.ts";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ requestId: string }> }
) {
  const auth = await authorizeRequest(req, ["coordinator", "blood_centre", "lab", "patient"]);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  const { requestId } = await params;
  const engine = getCoordinationEngine();
  const request = await engine.getStore().getRequest(requestId);

  if (!request) {
    return Response.json(
      { success: false, error: `Blood request '${requestId}' not found` },
      { status: 404 }
    );
  }

  if (Boolean((request as any).isDemo) !== Boolean(auth.user.isDemo)) {
    return Response.json(
      { success: false, error: "Forbidden: demo/production boundary mismatch" },
      { status: 403 }
    );
  }
  if (Boolean((request as any).isSynthetic) !== Boolean(auth.user.isSynthetic)) {
    return Response.json(
      { success: false, error: "Forbidden: synthetic/clinical boundary mismatch" },
      { status: 403 }
    );
  }

  if (auth.user.role === "coordinator") {
    let db: any = null;
    try {
      db = await getPersistentDb();
    } catch {
      db = null;
    }
    const coordScope = await resolveCoordinatorScope(auth.user, db);
    const effectiveCoordScope = {
      orgId:
        coordScope.orgId ||
        extractNonEmptyString(auth.user.organizationId) ||
        extractNonEmptyString(auth.user.orgId),
      siteId: coordScope.siteId || extractNonEmptyString(auth.user.siteId),
      isDemo: Boolean(auth.user.isDemo),
      isSynthetic: Boolean(auth.user.isSynthetic),
    };
    if (!isCoordinatorScopeAuthorized(effectiveCoordScope, extractScope(request))) {
      return Response.json(
        { success: false, error: "Forbidden: coordinator is outside request organization/site scope" },
        { status: 403 }
      );
    }
  }

  if (auth.user.role === "blood_centre" || auth.user.role === "lab") {
    const db = await getPersistentDb();
    const staffScopeResult = await verifyAndResolvePersistedStaffScope(auth.user, db);
    if ("error" in staffScopeResult) {
      return Response.json(
        { success: false, error: staffScopeResult.error },
        { status: staffScopeResult.status }
      );
    }
    if (!isCoordinatorScopeAuthorized(staffScopeResult.scope, extractScope(request))) {
      return Response.json(
        { success: false, error: "Forbidden: staff is outside request organization/site scope" },
        { status: 403 }
      );
    }
  }

  // Patients can only view their own requests
  if (auth.user.role === "patient" && request.input.patientId !== auth.user.userId) {
    return Response.json(
      { success: false, error: "Access denied to this blood request" },
      { status: 403 }
    );
  }

  // Sanitize candidates: mask phone numbers unless coordinator
  const sanitizeCandidate = (c: any) => {
    const { rawPhone, ...rest } = c;
    return {
      ...rest,
      phoneMasked: c.rawPhone ? (auth.user.role === "coordinator" ? c.rawPhone : "***") : undefined
    };
  };

  const sanitizedCandidates = (request.candidates || []).map(sanitizeCandidate);

  if (auth.user.role !== "coordinator") {
    const { backupCandidates: _omittedBackups, ...patientSafeRequest } = request;
    return Response.json({
      success: true,
      request: {
        ...patientSafeRequest,
        candidates: sanitizedCandidates
      }
    });
  }

  const sanitizedBackupCandidates = (request.backupCandidates || []).map(sanitizeCandidate);

  return Response.json({
    success: true,
    request: {
      ...request,
      candidates: sanitizedCandidates,
      backupCandidates: sanitizedBackupCandidates,
      backupCandidatesCount: sanitizedBackupCandidates.length
    }
  });
}
