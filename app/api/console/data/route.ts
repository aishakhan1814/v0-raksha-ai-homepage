import { authorizeCoordinator } from "../../../../lib/auth.ts";
import { getPersistentDb } from "../../../../lib/mongodb.ts";
import { getCoordinationEngine } from "../../../../lib/coordination/engine.ts";

function extractNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function resolveScope(record: any): {
  orgId: string | null;
  siteId: string | null;
  isDemo?: boolean;
  isSynthetic?: boolean;
} {
  return {
    orgId: extractNonEmptyString(record?.organizationId) || extractNonEmptyString(record?.orgId),
    siteId: extractNonEmptyString(record?.siteId),
    ...(record?.isDemo === true ? { isDemo: true } : {}),
    ...(record?.isSynthetic === true ? { isSynthetic: true } : {}),
  };
}

function isCoordinatorScopeAuthorized(
  coordinator: { orgId: string | null; siteId: string | null; isDemo?: boolean; isSynthetic?: boolean },
  record: { orgId: string | null; siteId: string | null; isDemo?: boolean; isSynthetic?: boolean }
): boolean {
  if (Boolean(coordinator.isDemo) !== Boolean(record.isDemo)) return false;
  if (Boolean(coordinator.isSynthetic) !== Boolean(record.isSynthetic)) return false;
  if (!coordinator.orgId && !coordinator.siteId) return false;
  if (!record.orgId && !record.siteId) return false;

  if (coordinator.orgId && coordinator.siteId) {
    return record.orgId === coordinator.orgId && record.siteId === coordinator.siteId;
  }

  if (coordinator.siteId) {
    return record.siteId === coordinator.siteId;
  }

  if (coordinator.orgId) {
    return record.orgId === coordinator.orgId;
  }

  return false;
}

const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;

function isAbsentDonationDate(raw: unknown): boolean {
  if (raw === undefined || raw === null) return true;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed === "" || trimmed.toLowerCase() === "never";
  }
  return false;
}

function parseDonationTimestamp(raw: unknown): number | null {
  if (raw instanceof Date) {
    const ts = raw.getTime();
    return Number.isFinite(ts) ? ts : null;
  }
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1. Strict YYYY-MM-DD with calendar validation
  const ymdMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (ymdMatch) {
    const year = Number(ymdMatch[1]);
    const month = Number(ymdMatch[2]);
    const day = Number(ymdMatch[3]);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    if (
      parsed.getUTCFullYear() !== year ||
      parsed.getUTCMonth() !== month - 1 ||
      parsed.getUTCDate() !== day
    ) {
      return null;
    }
    return parsed.getTime();
  }

  // 2. Strict ISO 8601 timestamp (YYYY-MM-DDTHH:mm(:ss(.sss))?(Z|±HH:mm))
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/.exec(trimmed);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    const hour = Number(isoMatch[4]);
    const minute = Number(isoMatch[5]);
    const second = isoMatch[6] !== undefined ? Number(isoMatch[6]) : 0;

    const cal = new Date(Date.UTC(year, month - 1, day));
    if (
      cal.getUTCFullYear() !== year ||
      cal.getUTCMonth() !== month - 1 ||
      cal.getUTCDate() !== day ||
      hour > 23 ||
      minute > 59 ||
      second > 59
    ) {
      return null;
    }
    const ts = Date.parse(trimmed);
    return Number.isFinite(ts) ? ts : null;
  }

  return null;
}

function isDonorEligible(d: any, nowMs: number = Date.now()): boolean {
  if (d?.hasConditions === "yes") return false;
  if (d?.conditions !== undefined && d?.conditions !== null && d?.conditions !== "") return false;

  const lastDonated = d?.lastDonated ?? d?.lastDonation;
  if (isAbsentDonationDate(lastDonated)) {
    return true;
  }

  const ts = parseDonationTimestamp(lastDonated);
  if (ts === null || ts > nowMs) {
    return false;
  }

  return nowMs - ts >= NINETY_DAYS_MS;
}

export async function GET(request: Request) {
  const auth = await authorizeCoordinator(request);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  try {
    const db = await getPersistentDb();

    // 1. Fail-closed coordinator identity binding & organization/site scope verification
    const authUserId = extractNonEmptyString(auth.user.userId);
    if (!authUserId) {
      return Response.json(
        { success: false, error: "Forbidden: verifiable coordinator identity is required." },
        { status: 403 }
      );
    }

    const coordinatorMatches = await db
      .collection("coordinators")
      .find({ coordinatorId: authUserId })
      .toArray();
    const matchingCoordinators = coordinatorMatches.filter(
      (doc: any) => doc?.coordinatorId === authUserId
    );
    if (matchingCoordinators.length !== 1) {
      return Response.json(
        { success: false, error: "Forbidden: unique verifiable coordinator record is required." },
        { status: 403 }
      );
    }
    const coordinatorDoc = matchingCoordinators[0];

    if (coordinatorDoc?.role && coordinatorDoc.role !== "coordinator") {
      return Response.json(
        { success: false, error: "Forbidden: invalid coordinator role binding." },
        { status: 403 }
      );
    }

    const sessionEmail = extractNonEmptyString(auth.user.email)?.toLowerCase() || null;
    const docEmail = extractNonEmptyString(coordinatorDoc?.email)?.toLowerCase() || null;
    if ((sessionEmail || docEmail) && sessionEmail !== docEmail) {
      return Response.json(
        { success: false, error: "Forbidden: coordinator session email does not match coordinator record." },
        { status: 403 }
      );
    }

    if (
      Boolean(coordinatorDoc?.isDemo) !== Boolean(auth.user.isDemo) ||
      Boolean(coordinatorDoc?.isSynthetic) !== Boolean(auth.user.isSynthetic)
    ) {
      return Response.json(
        { success: false, error: "Forbidden: coordinator environment boundary mismatch." },
        { status: 403 }
      );
    }

    const coordinatorScope = resolveScope(coordinatorDoc);
    if (!coordinatorScope.orgId && !coordinatorScope.siteId) {
      return Response.json(
        {
          success: false,
          error: "Forbidden: verifiable organization/site scope is required for console access.",
        },
        { status: 403 }
      );
    }

    // 2. Retrieve blood requests from canonical CoordinationStore (no hardcoded seeding)
    const store = getCoordinationEngine().getStore();
    const rawRequests = await store.listRequests();
    const scopedRequests = rawRequests.filter((r: any) =>
      isCoordinatorScopeAuthorized(coordinatorScope, resolveScope({ ...r?.input, ...r }))
    );

    const mappedRequests = scopedRequests.map((r: any) => {
      const input = r.input || {};
      let patientName = input.patientName || r.patientName || "";
      if (!patientName && (r.firstName || r.lastName)) {
        patientName = `${r.firstName || ""} ${r.lastName || ""}`.trim();
      }
      if (!patientName) patientName = "Anonymous Patient";

      return {
        requestId: r.requestId,
        patientId: input.patientId || r.patientId || undefined,
        patientName,
        bloodType: input.bloodGroup || r.bloodType || r.bloodGroup || "",
        hospitalName: input.hospital || r.hospitalName || "",
        city: input.city || r.city || r.patientCity || "",
        diagnosis: input.diagnosis || r.diagnosis || undefined,
        urgency: input.urgency || r.urgency || "ROUTINE",
        status: r.status || "CREATED",
        assignedCoordinatorId: r.assignedCoordinatorId || null,
        assignedCoordinatorName: r.assignedCoordinatorName || null,
        assignedAt: r.assignedAt || null,
        slaBreach: Boolean(r.slaBreach),
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        completedAt: r.completedAt,
        escalatedAt: r.escalatedAt,
        auditHistory: Array.isArray(r.auditHistory) ? r.auditHistory : [],
      };
    });

    // 3. Fetch persisted bridges and inactive_users scoped to coordinator (honest empty arrays, no seeding)
    const allBridges = (await db.collection("bridges").find({}).toArray()) as any[];
    const scopedBridges = allBridges
      .filter((b: any) => isCoordinatorScopeAuthorized(coordinatorScope, resolveScope(b)))
      .map(({ _id, ...rest }) => rest);

    const allInactive = (await db.collection("inactive_users").find({}).toArray()) as any[];
    const scopedInactive = allInactive
      .filter((u: any) => isCoordinatorScopeAuthorized(coordinatorScope, resolveScope(u)))
      .map(({ _id, ...rest }) => rest);

    // 4. Fetch persisted donors scoped to coordinator
    const allDonors = (await db.collection("donors").find({}).toArray()) as any[];
    const scopedDonors = allDonors.filter((d: any) =>
      isCoordinatorScopeAuthorized(coordinatorScope, resolveScope(d))
    );

    // 5. Compute Stats strictly from persisted scoped records
    const terminalStatuses = new Set([
      "COMPLETED",
      "CANCELLED",
      "COORDINATOR_REJECTED",
      "completed",
      "fulfilled",
      "cancelled",
    ]);
    const activeRequestsCount = mappedRequests.filter(
      (r: any) => !terminalStatuses.has(String(r.status))
    ).length;
    const criticalRequestsCount = mappedRequests.filter((r: any) => {
      const st = String(r.status).toUpperCase();
      const urg = String(r.urgency).toUpperCase();
      return st === "ESCALATED" || urg === "CRITICAL" || urg === "HIGH";
    }).length;

    const stats = {
      activeMatchEvents: activeRequestsCount.toString(),
      criticalPatients: criticalRequestsCount.toString(),
      activeDonorBridgePool: scopedDonors.length.toString(),
      avgBridgeResponse: "—",
    };

    // 6. Compute Step Functions strictly from persisted scoped requests
    const stepFunctions = mappedRequests.slice(-4).map((r: any, idx: number) => {
      const st = String(r.status).toUpperCase();
      let status = "RUNNING";
      let step = "Outreach WaitPeriod";
      let duration = "0m 0s";

      if (st === "COMPLETED" || st === "ACCEPTED_FULFILLED" || st === "FULFILLED") {
        status = "SUCCEEDED";
        step = "EndFulfilled";
      } else if (st === "ESCALATED") {
        status = "ESCALATED";
        step = "EscalateOutreach";
      } else if (st === "CANCELLED" || st === "COORDINATOR_REJECTED") {
        status = "ABORTED";
        step = "WorkflowClosed";
      }

      if (r.createdAt) {
        const diffMs = Math.max(0, Date.now() - new Date(r.createdAt).getTime());
        const diffMins = Math.floor(diffMs / 60000);
        const diffSecs = Math.floor((diffMs % 60000) / 1000);
        duration = `${diffMins}m ${diffSecs}s`;
      }

      return {
        id: `SF-${r.requestId ? String(r.requestId).substring(4) : 9870 + idx}`,
        patient: r.patientName || "Emergency Request",
        status,
        duration,
        step,
      };
    });

    // 7. Compute Activity Stream strictly from persisted audit history (no fabricated infra logs or raw PII)
    const logActivity: string[] = [];
    mappedRequests.slice(-5).forEach((r: any) => {
      const events = Array.isArray(r.auditHistory) ? r.auditHistory : [];
      events.slice(-2).forEach((ev: any) => {
        logActivity.push(
          `[${ev.timestamp || r.createdAt || ""}] ${ev.action || r.status} (${r.requestId})`
        );
      });
      if (String(r.status).toUpperCase() === "ESCALATED") {
        logActivity.push(`[WARN] SLA Breach detected for request ${r.requestId}.`);
      }
    });

    // 8. Compute Demand Map Supply Balance strictly from persisted scoped data (no hardcoded city counts)
    const cities = ["Mumbai", "Delhi", "Hyderabad", "Bengaluru", "Chennai"];
    const demandCities = cities.map((city) => {
      const cityLower = city.toLowerCase();
      const cityDonorsCount = scopedDonors.filter(
        (d: any) => typeof d?.city === "string" && d.city.trim().toLowerCase() === cityLower
      ).length;
      const cityRequestsCount = mappedRequests.filter(
        (r: any) => typeof r?.city === "string" && r.city.trim().toLowerCase() === cityLower
      ).length;

      let status: "Surplus" | "Balanced" | "Critical" | "No Data" = "No Data";
      let ratio = 0;

      if (cityDonorsCount > 0) {
        const val = (cityDonorsCount / (cityRequestsCount || 1)) * 10;
        ratio = Math.min(Math.round(val), 100);
        if (ratio < 40) {
          status = "Critical";
        } else if (ratio > 90) {
          status = "Surplus";
        } else {
          status = "Balanced";
        }
      } else if (cityRequestsCount > 0) {
        ratio = 10;
        status = "Critical";
      }

      return {
        city,
        requests: cityRequestsCount,
        donors: cityDonorsCount,
        status,
        ratio,
      };
    });

    // 9. Eligible donors & preview list strictly from persisted scoped donors
    const nowMs = Date.now();

    const eligibleDonors = scopedDonors
      .filter((d: any) => isDonorEligible(d, nowMs))
      .slice(0, 25)
      .map((d: any) => {
        let daysReady = 180;
        const lastDonatedVal = d.lastDonated ?? d.lastDonation;
        if (!isAbsentDonationDate(lastDonatedVal)) {
          const ts = parseDonationTimestamp(lastDonatedVal);
          if (ts !== null) {
            daysReady = Math.max(0, Math.floor((nowMs - ts - NINETY_DAYS_MS) / (1000 * 60 * 60 * 24)));
          }
        }
        return {
          name: d.name || `${d.firstName || ""} ${d.lastName || ""}`.trim() || "Eligible Donor",
          bloodType: d.bloodType || d.bloodGroup || "",
          city: d.city || "",
          readiness: "100%",
          daysReady,
        };
      });

    const mappedDonors = scopedDonors.slice(0, 10).map((d: any) => {
      const calcStatus: "eligible" | "deferred" = isDonorEligible(d, nowMs) ? "eligible" : "deferred";

      return {
        id: d.donorId || d.donor_id || d._id?.toString?.() || "",
        name: d.name || `${d.firstName || ""} ${d.lastName || ""}`.trim() || "Unknown Donor",
        bloodType: d.bloodType || d.bloodGroup || "",
        city: d.city || "",
        lastDonation: d.lastDonated || d.lastDonation || "Never",
        status: calcStatus,
      };
    });

    const cleanRequests = mappedRequests.map(({ auditHistory: _auditHistory, ...rest }: any) => rest);

    return Response.json({
      success: true,
      stats,
      donors: mappedDonors,
      bridges: scopedBridges,
      inactiveUsers: scopedInactive,
      bloodRequests: cleanRequests,
      stepFunctions,
      logActivity,
      demandCities,
      eligibleDonors,
    });
  } catch (err: any) {
    const isDbError =
      err?.name === "DatabasePersistenceUnavailableError" ||
      err?.name === "CoordinationPersistenceUnavailableError";
    console.error("Failed to fetch console data safely.");
    return Response.json(
      {
        success: false,
        error: isDbError
          ? "Persistent storage unavailable; console data could not be loaded."
          : "Unable to load console data.",
      },
      { status: isDbError ? 503 : 500 }
    );
  }
}
