import { authorizeRequest } from "../../../../lib/auth.ts";
import { getCoordinationEngine } from "../../../../lib/coordination/engine.ts";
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
      ...sanitizedBody
    } = body || {};

    const record = await engine.createRequest(sanitizedBody, {
      userId: auth.user.userId,
      role: auth.user.role as any,
      email: auth.user.email,
      organizationId: auth.user.organizationId,
      orgId: auth.user.orgId,
      siteId: auth.user.siteId,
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
  // Authorize: Coordinators and Patients can view requests
  const auth = await authorizeRequest(req, ["coordinator", "patient"]);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  try {
    const url = new URL(req.url);
    const statusFilter = url.searchParams.get("status") as any;
    const engine = getCoordinationEngine();
    const requests = await engine.getStore().listRequests(statusFilter || undefined);

    // If non-coordinator (e.g. patient), restrict to their own requests
    const filtered = auth.user.role === "coordinator"
      ? requests
      : requests.filter((r) => r.input.patientId === auth.user.userId);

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
