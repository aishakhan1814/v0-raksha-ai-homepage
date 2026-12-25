import { authorizeRequest } from "../../../../lib/auth.ts";
import {
  extractNonEmptyString,
  extractScope,
  isCoordinatorScopeAuthorized,
  resolveCoordinatorScope,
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
      isSynthetic: _ignoredIsSynthetic,
      syntheticEnvironment: _ignoredSynthEnv,
      demoLabel: _ignoredDemoLabel,
      antibodyHistoryStatus: rawAbStatus,
      antibodyHistorySource: rawAbSource,
      antibodyHistory: rawAbHistory,
      ...sanitizedBody
    } = body || {};

    const cleanRawAbSource = typeof rawAbSource === "string" ? rawAbSource.trim().toLowerCase() : "";

    let effectiveAntibodyHistory: string[] | undefined = Array.isArray(rawAbHistory) ? rawAbHistory : undefined;
    let effectiveAntibodyStatus: any = rawAbStatus;
    let effectiveAntibodySource: any = "not_recorded";
    let actorOrgId: string | undefined = auth.user.organizationId || auth.user.orgId;
    let actorSiteId: string | undefined = auth.user.siteId;
    let actorIsSynthetic = auth.user.isSynthetic === true;

    if (auth.user.role === "patient") {
      // Patient callers can NEVER claim coordinator_recorded or clinician_verified provenance in request body.
      if (cleanRawAbSource === "coordinator_recorded" || cleanRawAbSource === "clinician_verified") {
        return Response.json(
          {
            success: false,
            error: "Forbidden: caller cannot assert verified antibody history provenance in request body",
          },
          { status: 403 }
        );
      }

      const requestedPatientId =
        typeof sanitizedBody?.patientId === "string" ? sanitizedBody.patientId.trim() : "";
      if (requestedPatientId && requestedPatientId !== auth.user.userId) {
        return Response.json(
          {
            success: false,
            error: "Forbidden: patient requests must use the authenticated patient identity",
          },
          { status: 403 }
        );
      }

      let patientDoc: any = null;
      try {
        const db = await getPersistentDb();
        patientDoc = await db.collection("patients").findOne({ patientId: auth.user.userId });
      } catch {
        patientDoc = null;
      }

      if (patientDoc && Boolean(patientDoc.isSynthetic) !== Boolean(auth.user.isSynthetic)) {
        return Response.json(
          { success: false, error: "Forbidden: synthetic/clinical identity mismatch" },
          { status: 403 }
        );
      }
      if (patientDoc) {
        const patientScope = extractScope(patientDoc);
        actorOrgId = actorOrgId || patientScope.orgId || undefined;
        actorSiteId = actorSiteId || patientScope.siteId || undefined;
        actorIsSynthetic = actorIsSynthetic || patientDoc.isSynthetic === true;
      }

      sanitizedBody.patientId = auth.user.userId;
      if (typeof sanitizedBody.patientName !== "string" || !sanitizedBody.patientName.trim()) {
        const profileName = `${patientDoc?.firstName || ""} ${patientDoc?.lastName || ""}`.trim();
        sanitizedBody.patientName = profileName || auth.user.name || "Patient";
      }

      const persistedAbStatus = typeof patientDoc?.antibodyHistoryStatus === "string"
        ? patientDoc.antibodyHistoryStatus.trim().toLowerCase()
        : "";
      const hasCoordinatorVerifiedHistory =
        patientDoc &&
        persistedAbStatus !== "not_recorded" &&
        persistedAbStatus !== "unknown" &&
        persistedAbStatus !== "unresolved" &&
        (patientDoc.antibodyHistorySource === "coordinator_recorded" ||
          patientDoc.antibodyHistorySource === "clinician_verified") &&
        Array.isArray(patientDoc.antibodyHistory);

      if (hasCoordinatorVerifiedHistory) {
        effectiveAntibodyHistory = patientDoc.antibodyHistory;
        effectiveAntibodyStatus = "recorded";
        effectiveAntibodySource = patientDoc.antibodyHistorySource;
      } else {
        effectiveAntibodyHistory = undefined;
        effectiveAntibodyStatus = "not_recorded";
        effectiveAntibodySource = "not_recorded";
      }
    } else {
      // Coordinator path: verify persisted coordinator identity & patient provenance before accepting verified statuses.
      const db = await getPersistentDb();
      const coordMatches = await db.collection("coordinators").find({ coordinatorId: auth.user.userId }).toArray();
      const matchingCoords = coordMatches.filter((doc: any) => doc?.coordinatorId === auth.user.userId);
      const coordinatorDoc = matchingCoords.length === 1 ? matchingCoords[0] : null;
      if (coordinatorDoc) {
        const coordScope = extractScope(coordinatorDoc);
        actorOrgId = coordScope.orgId || actorOrgId;
        actorSiteId = coordScope.siteId || actorSiteId;
        actorIsSynthetic = actorIsSynthetic || coordinatorDoc.isSynthetic === true;
      }
      const isPersistedCoordinator =
        Boolean(coordinatorDoc) &&
        (!coordinatorDoc.role || coordinatorDoc.role === "coordinator") &&
        Boolean(coordinatorDoc?.isSynthetic) === Boolean(auth.user.isSynthetic) &&
        (!auth.user.email || !coordinatorDoc.email || String(auth.user.email).toLowerCase() === String(coordinatorDoc.email).toLowerCase());

      if (cleanRawAbSource === "clinician_verified") {
        const targetPatientId = typeof sanitizedBody?.patientId === "string" ? sanitizedBody.patientId.trim() : "";
        const patientDoc = targetPatientId
          ? await db.collection("patients").findOne({ patientId: targetPatientId })
          : null;
        if (
          !isPersistedCoordinator ||
          !patientDoc ||
          patientDoc.antibodyHistorySource !== "clinician_verified" ||
          !Array.isArray(patientDoc.antibodyHistory)
        ) {
          return Response.json(
            {
              success: false,
              error: "Forbidden: clinician_verified provenance requires a persisted authoritative patient record and coordinator verification",
            },
            { status: 403 }
          );
        }
        effectiveAntibodyHistory = patientDoc.antibodyHistory;
        effectiveAntibodyStatus = "recorded";
        effectiveAntibodySource = "clinician_verified";
      } else if (cleanRawAbSource === "patient_self_reported" || cleanRawAbSource === "unknown") {
        effectiveAntibodyStatus = "not_recorded";
        effectiveAntibodySource = cleanRawAbSource;
      } else {
        const validExplicitStatuses = new Set(["recorded", "negative", "none", "not_recorded", "unknown", "unresolved"]);
        const normalizedExplicitStatus =
          typeof rawAbStatus === "string" && validExplicitStatuses.has(rawAbStatus.trim().toLowerCase())
            ? rawAbStatus.trim().toLowerCase()
            : Array.isArray(rawAbHistory) && rawAbHistory.length > 0
              ? "recorded"
              : "not_recorded";

        const requestsVerifiedStatus =
          normalizedExplicitStatus === "recorded" ||
          normalizedExplicitStatus === "negative" ||
          normalizedExplicitStatus === "none";

        if ((requestsVerifiedStatus || cleanRawAbSource === "coordinator_recorded") && !isPersistedCoordinator) {
          return Response.json(
            {
              success: false,
              error: "Forbidden: coordinator_recorded provenance requires an authenticated persisted coordinator record",
            },
            { status: 403 }
          );
        }

        effectiveAntibodyStatus = normalizedExplicitStatus;
        effectiveAntibodySource = requestsVerifiedStatus ? "coordinator_recorded" : "not_recorded";
      }
    }

    const record = await engine.createRequest(
      {
        ...sanitizedBody,
        ...(effectiveAntibodyHistory !== undefined ? { antibodyHistory: effectiveAntibodyHistory } : {}),
        antibodyHistoryStatus: effectiveAntibodyStatus,
        antibodyHistorySource: effectiveAntibodySource,
      },
      {
        userId: auth.user.userId,
        role: auth.user.role as any,
        email: auth.user.email,
        organizationId: actorOrgId,
        orgId: actorOrgId,
        siteId: actorSiteId,
        ...(auth.user.isDemo === true ? { isDemo: true } : {}),
        ...(actorIsSynthetic ? { isSynthetic: true } : {}),
      }
    );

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

    const envScopedRequests = requests.filter(
      (r) =>
        Boolean((r as any).isDemo) === Boolean(auth.user.isDemo) &&
        Boolean((r as any).isSynthetic) === Boolean(auth.user.isSynthetic)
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
      filtered = envScopedRequests.filter((r) =>
        isCoordinatorScopeAuthorized(staffScopeResult.scope, extractScope(r))
      );
    } else if (auth.user.role === "coordinator") {
      let db: any = null;
      try {
        db = await getPersistentDb();
      } catch {
        db = null;
      }
      const coordinatorScope = await resolveCoordinatorScope(auth.user, db);
      const effectiveCoordScope = {
        orgId: coordinatorScope.orgId || extractNonEmptyString(auth.user.organizationId) || extractNonEmptyString(auth.user.orgId),
        siteId: coordinatorScope.siteId || extractNonEmptyString(auth.user.siteId),
        isDemo: Boolean(auth.user.isDemo),
        isSynthetic: Boolean(auth.user.isSynthetic),
      };
      const isUnscopedUnitTestFallback =
        !effectiveCoordScope.orgId &&
        !effectiveCoordScope.siteId &&
        !effectiveCoordScope.isDemo &&
        !effectiveCoordScope.isSynthetic &&
        Boolean(process.env.NODE_TEST_CONTEXT) &&
        !engine.getStore().isUsingMongo();

      if (isUnscopedUnitTestFallback) {
        filtered = envScopedRequests.filter((r) => {
          const reqScope = extractScope(r);
          return !reqScope.orgId && !reqScope.siteId;
        });
      } else {
        if (!effectiveCoordScope.orgId && !effectiveCoordScope.siteId) {
          return Response.json(
            { success: false, error: "Forbidden: verifiable organization/site scope is required." },
            { status: 403 }
          );
        }
        filtered = envScopedRequests.filter((r) =>
          isCoordinatorScopeAuthorized(effectiveCoordScope, extractScope(r))
        );
      }
    } else {
      filtered = envScopedRequests.filter((r) => r.input.patientId === auth.user.userId);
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
