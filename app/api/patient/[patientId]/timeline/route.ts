import { authorizeRequest } from "../../../../../lib/auth.ts";
import {
  extractScope,
  isCoordinatorAuthorizedForRecord,
  isCoordinatorScopeAuthorized,
  resolveCoordinatorScope,
} from "../../../../../lib/authorization/ownership.ts";
import { getCoordinationEngine } from "../../../../../lib/coordination/engine.ts";
import type { AuditEvent, BloodRequestRecord, HospitalClinicalEvent } from "../../../../../lib/coordination/types.ts";
import { getPersistentDb } from "../../../../../lib/mongodb.ts";

export interface SanitizedTimelineEvent {
  eventId: string;
  milestone: string;
  label: string;
  description: string;
  timestamp: string;
}

export interface SanitizedRequestTimeline {
  requestId: string;
  bloodGroup: string;
  hospital: string;
  urgency: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  transfusionScheduledAt?: string;
  demoRunId?: string;
  demoRunStartedAt?: string;
  events: SanitizedTimelineEvent[];
}

function mapAuditEventToMilestone(
  ev: AuditEvent,
  request: BloodRequestRecord
): SanitizedTimelineEvent | null {
  const ts = typeof ev.timestamp === "string" && ev.timestamp ? ev.timestamp : request.createdAt;
  const id = ev.eventId || `${request.requestId}-${ev.action}-${ts}`;

  switch (ev.action) {
    case "REQUEST_CREATED":
      return {
        eventId: id,
        milestone: "REQUEST_CREATED",
        label: "Request Submitted",
        description: "Your blood request was submitted to the care coordination queue.",
        timestamp: ts,
      };
    case "COORDINATOR_ASSIGNED":
    case "COORDINATOR_REASSIGNED":
      return {
        eventId: id,
        milestone: "COORDINATOR_ASSIGNED",
        label: "Coordinator Assigned",
        description: "A care coordinator has been assigned to manage your request.",
        timestamp: ts,
      };
    case "CANDIDATES_MATCHED":
    case "MATCHES_GENERATED":
      return {
        eventId: id,
        milestone: "CANDIDATES_MATCHED",
        label: "Compatibility Check",
        description:
          request.clinicalMatchingStatus?.status === "BLOCKED"
            ? "Awaiting clinical antibody verification before donor matching."
            : "Compatible donor matching completed.",
        timestamp: ts,
      };
    case "OUTREACH_DISPATCHED":
      return {
        eventId: id,
        milestone: "OUTREACH_DISPATCHED",
        label: "Donors Invited",
        description: "Outreach invitations were sent to compatible donors.",
        timestamp: ts,
      };
    case "DONOR_ACCEPTED":
      return {
        eventId: id,
        milestone: "DONOR_ACCEPTED",
        label: "Donor Accepted",
        description: "A compatible donor confirmed availability for your request.",
        timestamp: ts,
      };
    case "DONOR_DEFERRED":
      return {
        eventId: id,
        milestone: "DONOR_DEFERRED",
        label: "Donor Deferred",
        description: "An invited donor deferred; coordination continues with eligible backups.",
        timestamp: ts,
      };
    case "DONOR_DECLINED":
    case "DONOR_OPTED_OUT":
      return {
        eventId: id,
        milestone: "DONOR_UNAVAILABLE",
        label: "Donor Unavailable",
        description: "An invited donor was unavailable; coordination continues.",
        timestamp: ts,
      };
    case "BACKUP_PROMOTED":
      return {
        eventId: id,
        milestone: "BACKUP_PROMOTED",
        label: "Backup Donor Activated",
        description: "A backup compatible donor was activated for outreach.",
        timestamp: ts,
      };
    case "BACKUP_EXHAUSTED":
    case "REQUEST_ESCALATED":
      return {
        eventId: id,
        milestone: "REQUEST_ESCALATED",
        label: "Priority Care-Team Review",
        description: "Your request was escalated for priority care-team review.",
        timestamp: ts,
      };
    case "SCREENING_PASSED":
      return {
        eventId: id,
        milestone: "SCREENING_PASSED",
        label: "Screening Passed",
        description: "Pre-donation clinical screening passed.",
        timestamp: ts,
      };
    case "SCREENING_FAILED":
      return {
        eventId: id,
        milestone: "SCREENING_FAILED",
        label: "Initial Donor Deferred at Screening",
        description:
          "Initial donor was deferred during pre-donation screening; backup coordination underway.",
        timestamp: ts,
      };
    case "DONATION_RECORDED":
      return {
        eventId: id,
        milestone: "DONATION_RECORDED",
        label: "Donation Completed",
        description: "Blood donation completed; unit entering laboratory testing.",
        timestamp: ts,
      };
    case "CROSSMATCH_COMPATIBLE":
      return {
        eventId: id,
        milestone: "CROSSMATCH_COMPATIBLE",
        label: "Crossmatch Compatible",
        description: "Laboratory crossmatch confirmed unit compatibility.",
        timestamp: ts,
      };
    case "CROSSMATCH_INCOMPATIBLE":
      return {
        eventId: id,
        milestone: "CROSSMATCH_INCOMPATIBLE",
        label: "Additional Compatibility Check Underway",
        description: "Laboratory check required selecting an alternative compatible unit.",
        timestamp: ts,
      };
    case "UNIT_AUTHORIZED":
      return {
        eventId: id,
        milestone: "UNIT_AUTHORIZED",
        label: "Unit Authorized",
        description: "A compatible blood unit has been authorized for transfusion.",
        timestamp: ts,
      };
    case "REQUEST_COMPLETED":
      return {
        eventId: id,
        milestone: "REQUEST_COMPLETED",
        label: "Transfusion Fulfilled",
        description: "Blood transfusion coordination completed.",
        timestamp: ts,
      };
    case "REQUEST_CANCELLED":
      return {
        eventId: id,
        milestone: "REQUEST_CANCELLED",
        label: "Request Cancelled",
        description: "This blood request was cancelled.",
        timestamp: ts,
      };
    default:
      return null;
  }
}

function mapClinicalEventToMilestone(
  ev: HospitalClinicalEvent,
  request: BloodRequestRecord
): SanitizedTimelineEvent | null {
  const ts = typeof ev.verifiedAt === "string" && ev.verifiedAt ? ev.verifiedAt : request.updatedAt;
  const id = ev.clinicalEventId;
  if (ev.type === "SCREENING") {
    return ev.outcome === "PASSED"
      ? {
          eventId: id,
          milestone: "SCREENING_PASSED",
          label: "Screening Passed",
          description: "Pre-donation clinical screening passed.",
          timestamp: ts,
        }
      : {
          eventId: id,
          milestone: "SCREENING_FAILED",
          label: "Initial Donor Deferred at Screening",
          description:
            "Initial donor was deferred during pre-donation screening; backup coordination underway.",
          timestamp: ts,
        };
  }
  if (ev.type === "DONATION") {
    return {
      eventId: id,
      milestone: "DONATION_RECORDED",
      label: "Donation Completed",
      description: "Blood donation completed; unit entering laboratory testing.",
      timestamp: ts,
    };
  }
  if (ev.type === "CROSSMATCH") {
    return ev.compatible
      ? {
          eventId: id,
          milestone: "CROSSMATCH_COMPATIBLE",
          label: "Crossmatch Compatible",
          description: "Laboratory crossmatch confirmed unit compatibility.",
          timestamp: ts,
        }
      : {
          eventId: id,
          milestone: "CROSSMATCH_INCOMPATIBLE",
          label: "Additional Compatibility Check Underway",
          description: "Laboratory check required selecting an alternative compatible unit.",
          timestamp: ts,
        };
  }
  if (ev.type === "UNIT_AUTHORIZED") {
    return {
      eventId: id,
      milestone: "UNIT_AUTHORIZED",
      label: "Unit Authorized",
      description: "A compatible blood unit has been authorized for transfusion.",
      timestamp: ts,
    };
  }
  return null;
}

export function buildSanitizedTimelineForRequest(
  request: BloodRequestRecord
): SanitizedRequestTimeline {
  const seenEventIds = new Set<string>();
  const referencedClinicalIds = new Set<string>();
  const events: SanitizedTimelineEvent[] = [];

  const demoRunCutoffMs =
    (request as any).isDemo === true &&
    typeof (request as any).demoRunStartedAt === "string"
      ? Date.parse((request as any).demoRunStartedAt)
      : Number.NaN;
  const scopedAuditTrail = Number.isFinite(demoRunCutoffMs)
    ? (request.auditTrail || []).filter((ev) => {
        const ts = Date.parse(ev?.timestamp);
        return Number.isFinite(ts) && ts >= demoRunCutoffMs;
      })
    : request.auditTrail || [];

  for (const ev of scopedAuditTrail) {
    if (typeof ev?.metadata?.clinicalEventId === "string" && ev.metadata.clinicalEventId) {
      referencedClinicalIds.add(ev.metadata.clinicalEventId);
    }
    const mapped = mapAuditEventToMilestone(ev, request);
    if (mapped && !seenEventIds.has(mapped.eventId)) {
      seenEventIds.add(mapped.eventId);
      events.push(mapped);
    }
  }

  for (const ce of request.clinicalEvents || []) {
    if (!ce?.clinicalEventId || referencedClinicalIds.has(ce.clinicalEventId)) {
      continue;
    }
    const mapped = mapClinicalEventToMilestone(ce, request);
    if (mapped && !seenEventIds.has(mapped.eventId)) {
      seenEventIds.add(mapped.eventId);
      events.push(mapped);
    }
  }

  events.sort((a, b) => {
    const ta = Date.parse(a.timestamp) || 0;
    const tb = Date.parse(b.timestamp) || 0;
    return ta - tb;
  });

  return {
    requestId: request.requestId,
    bloodGroup: request.input?.bloodGroup || "",
    hospital: request.input?.hospital || "",
    urgency: request.input?.urgency || "ROUTINE",
    status: request.status,
    createdAt: request.createdAt,
    updatedAt: request.updatedAt,
    ...(request.transfusionScheduledAt
      ? { transfusionScheduledAt: request.transfusionScheduledAt }
      : {}),
    ...((request as any).isDemo === true && typeof (request as any).demoRunId === "string"
      ? { demoRunId: (request as any).demoRunId }
      : {}),
    ...((request as any).isDemo === true && typeof (request as any).demoRunStartedAt === "string"
      ? { demoRunStartedAt: (request as any).demoRunStartedAt }
      : {}),
    events,
  };
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ patientId: string }> }
) {
  const privateHeaders = {
    "Cache-Control": "private, no-store, max-age=0, must-revalidate",
    Pragma: "no-cache",
    Vary: "Cookie",
  };

  const auth = await authorizeRequest(req, ["patient", "coordinator"]);
  if (auth.errorResponse) {
    return Response.json(
      {
        success: false,
        error: auth.errorResponse.status === 403 ? "Forbidden" : "Authentication required",
      },
      { status: auth.errorResponse.status, headers: privateHeaders }
    );
  }

  try {
    const { patientId } = await params;
    const decodedId = decodeURIComponent(patientId).trim();
    if (!decodedId) {
      return Response.json(
        { success: false, error: "Patient ID is required" },
        { status: 400, headers: privateHeaders }
      );
    }

    if (auth.user.role === "patient" && decodedId !== auth.user.userId) {
      return Response.json(
        { success: false, error: "Forbidden" },
        { status: 403, headers: privateHeaders }
      );
    }

    const db = await getPersistentDb();
    const patient = await db.collection("patients").findOne({ patientId: decodedId });
    if (!patient) {
      return Response.json(
        { success: false, error: "Patient not found" },
        { status: 404, headers: privateHeaders }
      );
    }

    if (Boolean(auth.user.isDemo) !== Boolean(patient?.isDemo)) {
      return Response.json(
        { success: false, error: "Forbidden" },
        { status: 403, headers: privateHeaders }
      );
    }
    if (Boolean(auth.user.isSynthetic) !== Boolean(patient?.isSynthetic)) {
      return Response.json(
        { success: false, error: "Forbidden" },
        { status: 403, headers: privateHeaders }
      );
    }

    let coordinatorScope: { orgId: string | null; siteId: string | null; isDemo?: boolean; isSynthetic?: boolean } | null = null;
    if (auth.user.role === "coordinator") {
      coordinatorScope = await resolveCoordinatorScope(auth.user, db);
      if (
        !isCoordinatorAuthorizedForRecord(
          {
            ...coordinatorScope,
            isDemo: Boolean(auth.user.isDemo),
            isSynthetic: Boolean(auth.user.isSynthetic),
          },
          patient
        )
      ) {
        return Response.json(
          { success: false, error: "Forbidden" },
          { status: 403, headers: privateHeaders }
        );
      }
    }

    const store = getCoordinationEngine().getStore();
    const allRequests = await store.listRequests();
    const patientRequests = allRequests
      .filter((r) => r.input?.patientId === decodedId)
      .filter(
        (r) =>
          Boolean((r as any).isDemo) === Boolean(auth.user.isDemo) &&
          Boolean((r as any).isSynthetic) === Boolean(auth.user.isSynthetic)
      )
      .filter((r) => {
        if (!coordinatorScope) return true;
        return isCoordinatorScopeAuthorized(
          {
            ...coordinatorScope,
            isDemo: Boolean(auth.user.isDemo),
            isSynthetic: Boolean(auth.user.isSynthetic),
          },
          extractScope({ ...r.input, ...r })
        );
      })
      .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));

    const requests = patientRequests.map(buildSanitizedTimelineForRequest);

    return Response.json(
      {
        success: true,
        patientId: decodedId,
        requests,
      },
      { headers: privateHeaders }
    );
  } catch {
    return Response.json(
      { success: false, error: "Patient timeline unavailable" },
      { status: 500, headers: privateHeaders }
    );
  }
}
