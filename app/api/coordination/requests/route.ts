import { authorizeRequest } from "../../../../lib/auth.ts";
import {
  extractScope,
  isCoordinatorScopeAuthorized,
  verifyAndResolvePersistedStaffScope,
} from "../../../../lib/authorization/ownership.ts";
import { getCoordinationEngine } from "../../../../lib/coordination/engine.ts";
import { getPersistentDb } from "../../../../lib/mongodb.ts";
import type { BloodRequestRecord } from "../../../../lib/coordination/types.ts";

function sanitizeRequestForRole(request: BloodRequestRecord, role: string) {
  const isCoordinator = role === "coordinator";
  const sanitizeCandidate = (c: any) => {
    const { rawPhone, ...rest } = c;
    return {
      ...rest,
      phoneMasked: c.rawPhone ? (isCoordinator ? c.rawPhone : "***") : undefined,
    };
  };

  const sanitizedCandidates = (request.candidates || []).map(sanitizeCandidate);

  if (!isCoordinator) {
    const {
      backupCandidates: _omittedBackups,
      backupCandidatesCount: _omittedCount,
      ...patientSafeRequest
    } = request as BloodRequestRecord & { backupCandidatesCount?: number };
    return {
      ...patientSafeRequest,
      candidates: sanitizedCandidates,
    };
  }

  const sanitizedBackupCandidates = (request.backupCandidates || []).map(sanitizeCandidate);
  return {
    ...request,
    candidates: sanitizedCandidates,
    backupCandidates: sanitizedBackupCandidates,
    backupCandidatesCount: sanitizedBackupCandidates.length,
  };
}

export async function POST(req: Request) {
  // 1. Authorize: Coordinator or Patient can submit a blood request
  const auth = await authorizeRequest(req, ["coordinator", "patient"]);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  try {
    const body = await req.json();
    const engine = getCoordinationEngine();

    const {
      organizationId: _ignoredOrgId,
      orgId: _ignoredShortOrgId,
      siteId: _ignoredSiteId,
      isDemo: _ignoredIsDemo,
      demoLabel: _ignoredDemoLabel,
      ...sanitizedBody
    } = body || {};

    const record = await engine.createRequest(sanitizedBody, {
      userId: auth.user.userId,
      role: auth.user.role as any,
      email: auth.user.email,
      organizationId: auth.user.organizationId,
      orgId: auth.user.orgId,
      siteId: auth.user.siteId,
      ...(auth.user.isDemo === true ? { isDemo: true } : {}),
    });

    return Response.json({
      success: true,
      message: "Blood request created successfully",
      request: sanitizeRequestForRole(record, auth.user.role)
    }, { status: 201 });
  } catch (err: any) {
    return Response.json({
      success: false,
      error: err.message || "Failed to create blood request"
    }, { status: 400 });
  }
}

export async function GET(req: Request) {
  // Authorize: Coordinators, Blood Centre, Lab, and Patients can view scoped requests
  const auth = await authorizeRequest(req, ["coordinator", "blood_centre", "lab", "patient"]);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  try {
    const url = new URL(req.url);
    const statusFilter = url.searchParams.get("status") as any;
    const engine = getCoordinationEngine();
    const requests = await engine.getStore().listRequests(statusFilter || undefined);

    const demoScopedRequests = requests.filter(
      (r) => Boolean((r as any).isDemo) === Boolean(auth.user.isDemo)
    );

    let filtered: BloodRequestRecord[] = [];
    if (auth.user.role === "blood_centre" || auth.user.role === "lab") {
      const db = await getPersistentDb();
      const staffScopeResult = await verifyAndResolvePersistedStaffScope(auth.user, db);
      if ("error" in staffScopeResult) {
        return Response.json(
          { success: false, error: staffScopeResult.error },
          { status: staffScopeResult.status }
        );
      }
      filtered = demoScopedRequests.filter((r) =>
        isCoordinatorScopeAuthorized(staffScopeResult.scope, extractScope(r))
      );
    } else if (auth.user.role === "coordinator") {
      filtered = demoScopedRequests;
    } else {
      filtered = demoScopedRequests.filter((r) => r.input.patientId === auth.user.userId);
    }

    const sanitizedRequests = filtered.map((r) => sanitizeRequestForRole(r, auth.user.role));

    return Response.json({
      success: true,
      count: sanitizedRequests.length,
      requests: sanitizedRequests
    });
  } catch (err: any) {
    return Response.json({
      success: false,
      error: err.message || "Failed to list requests"
    }, { status: 500 });
  }
}
