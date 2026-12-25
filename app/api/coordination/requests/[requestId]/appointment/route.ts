import { authorizeRequest } from "../../../../../../lib/auth.ts";
import {
  extractNonEmptyString,
  extractScope,
  isCoordinatorScopeAuthorized,
  verifyAndResolvePersistedStaffScope,
} from "../../../../../../lib/authorization/ownership.ts";
import { getCoordinationEngine } from "../../../../../../lib/coordination/engine.ts";
import {
  HOSPITAL_APPROVED_PREP_GUIDANCE,
  normalizePreparationInstructions,
} from "../../../../../../lib/coordination/prep-instructions.ts";
import { getPersistentDb } from "../../../../../../lib/mongodb.ts";
import { createInAppNotificationIdempotent } from "../../../../../../lib/notifications/in-app.ts";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ requestId: string }> }
) {
  const auth = await authorizeRequest(req, ["coordinator", "blood_centre", "lab", "donor"]);
  if (auth.errorResponse) return auth.errorResponse;

  try {
    const { requestId } = await params;
    const engine = getCoordinationEngine();
    const reqRecord = await engine.getStore().getRequest(requestId);
    if (!reqRecord) {
      return Response.json({ success: false, error: `Blood request '${requestId}' not found` }, { status: 404 });
    }
    if (Boolean((reqRecord as any).isDemo) !== Boolean(auth.user.isDemo)) {
      return Response.json({ success: false, error: "Forbidden: demo/production boundary mismatch" }, { status: 403 });
    }
    if (Boolean((reqRecord as any).isSynthetic) !== Boolean(auth.user.isSynthetic)) {
      return Response.json({ success: false, error: "Forbidden: synthetic/clinical boundary mismatch" }, { status: 403 });
    }

    const db = await getPersistentDb();
    if (auth.user.role === "donor") {
      const appt = await db.collection("appointments").findOne({
        requestId,
        donorId: auth.user.userId,
      });
      if (
        !appt ||
        Boolean(appt?.isDemo) !== Boolean(auth.user.isDemo) ||
        Boolean(appt?.isSynthetic) !== Boolean(auth.user.isSynthetic)
      ) {
        return Response.json({ success: true, appointments: [] });
      }
      const { _id, patientName: _hiddenName, patientPhone: _hiddenPhone, ...safeAppt } = appt;
      return Response.json({ success: true, appointments: [safeAppt] });
    }

    const verified = await verifyAndResolvePersistedStaffScope(auth.user, db);
    if ("error" in verified) {
      return Response.json({ success: false, error: verified.error }, { status: verified.status });
    }
    if (!isCoordinatorScopeAuthorized(verified.scope, extractScope(reqRecord))) {
      return Response.json({ success: false, error: "Forbidden: request outside staff scope" }, { status: 403 });
    }
    if (
      auth.user.role === "coordinator" &&
      reqRecord.assignedCoordinatorId &&
      reqRecord.assignedCoordinatorId !== auth.user.userId
    ) {
      return Response.json(
        { success: false, error: "Forbidden: request is owned by another assigned coordinator" },
        { status: 403 }
      );
    }

    const docs = await db.collection("appointments").find({ requestId }).toArray();
    const visible = docs
      .filter(
        (d: any) =>
          Boolean(d?.isDemo) === Boolean(auth.user.isDemo) &&
          Boolean(d?.isSynthetic) === Boolean(auth.user.isSynthetic)
      )
      .map(({ _id, ...rest }: any) => rest);
    return Response.json({ success: true, appointments: visible });
  } catch (err: any) {
    const isDbError =
      err?.name === "DatabasePersistenceUnavailableError" ||
      err?.name === "CoordinationPersistenceUnavailableError";
    return Response.json(
      { success: false, error: isDbError ? err.message : "Failed to fetch appointments" },
      { status: isDbError ? 503 : 500 }
    );
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ requestId: string }> }
) {
  const auth = await authorizeRequest(req, ["coordinator"]);
  if (auth.errorResponse) return auth.errorResponse;

  const authUserId = extractNonEmptyString(auth.user.userId);
  if (!authUserId) {
    return Response.json({ success: false, error: "Forbidden: coordinator identity required" }, { status: 403 });
  }

  const { requestId } = await params;
  let body: any = {};
  try {
    body = await req.json();
  } catch {
    return Response.json({ success: false, error: "Invalid JSON body" }, { status: 400 });
  }

  const donorId = extractNonEmptyString(body?.donorId);
  const scheduledAtRaw = extractNonEmptyString(body?.scheduledAt);
  if (!donorId || !scheduledAtRaw) {
    return Response.json(
      { success: false, error: "donorId and scheduledAt (ISO-8601 timestamp) are required" },
      { status: 400 }
    );
  }

  const parsedDateMs = Date.parse(scheduledAtRaw);
  if (Number.isNaN(parsedDateMs)) {
    return Response.json(
      { success: false, error: "Invalid scheduledAt timestamp" },
      { status: 400 }
    );
  }
  const scheduledAt = new Date(parsedDateMs).toISOString();

  const customInstructions = normalizePreparationInstructions(body?.preparationInstructions);
  const preparationInstructions =
    customInstructions.length > 0
      ? customInstructions
      : body?.useHospitalApprovedDefaults === true
      ? HOSPITAL_APPROVED_PREP_GUIDANCE.map((g) => g.instruction)
      : [];

  if (preparationInstructions.length === 0) {
    return Response.json(
      {
        success: false,
        error: "Hospital-approved preparation instructions are required (supply preparationInstructions or useHospitalApprovedDefaults: true)",
      },
      { status: 400 }
    );
  }

  try {
    const db = await getPersistentDb();
    const verified = await verifyAndResolvePersistedStaffScope(auth.user, db);
    if ("error" in verified) {
      return Response.json({ success: false, error: verified.error }, { status: verified.status });
    }

    const engine = getCoordinationEngine();
    const reqRecord = await engine.getStore().getRequest(requestId);
    if (!reqRecord) {
      return Response.json({ success: false, error: `Blood request '${requestId}' not found` }, { status: 404 });
    }
    if (Boolean((reqRecord as any).isDemo) !== Boolean(auth.user.isDemo)) {
      return Response.json({ success: false, error: "Forbidden: demo/production boundary mismatch" }, { status: 403 });
    }
    if (Boolean((reqRecord as any).isSynthetic) !== Boolean(auth.user.isSynthetic)) {
      return Response.json({ success: false, error: "Forbidden: synthetic/clinical boundary mismatch" }, { status: 403 });
    }
    if (!isCoordinatorScopeAuthorized(verified.scope, extractScope(reqRecord))) {
      return Response.json({ success: false, error: "Forbidden: request outside coordinator scope" }, { status: 403 });
    }
    if (reqRecord.assignedCoordinatorId && reqRecord.assignedCoordinatorId !== authUserId) {
      return Response.json(
        { success: false, error: "Forbidden: only the assigned coordinator can schedule donor appointments" },
        { status: 403 }
      );
    }

    const candidate = (reqRecord.candidates || []).find((c) => c.donorId === donorId);
    if (!candidate) {
      return Response.json(
        { success: false, error: `Donor '${donorId}' is not a shortlisted candidate for request '${requestId}'` },
        { status: 400 }
      );
    }
    if (candidate.responseStatus !== "ACCEPTED") {
      return Response.json(
        {
          success: false,
          error: `Cannot schedule appointment before donor acceptance (current status: '${candidate.responseStatus}')`,
        },
        { status: 409 }
      );
    }

    const hospitalName =
      extractNonEmptyString(body?.hospitalName) ||
      reqRecord.input?.hospital ||
      "Hospital Blood Centre";
    const reportingLocation =
      extractNonEmptyString(body?.reportingLocation) ||
      `${hospitalName} — Blood Bank Reception`;
    const coordinatorNotes = extractNonEmptyString(body?.coordinatorNotes) || undefined;
    const nowIso = new Date().toISOString();
    const appointmentId = `APPT-${requestId}-${donorId}`;

    const existing = await db.collection("appointments").findOne({ appointmentId });
    const reqScope = extractScope(reqRecord);
    const orgId = reqScope.orgId || verified.scope.orgId || undefined;
    const siteId = reqScope.siteId || verified.scope.siteId || undefined;

    const apptDoc = {
      appointmentId,
      requestId,
      donorId,
      donor_id: donorId,
      patientId: reqRecord.input?.patientId,
      // Donor-safe non-PII label (avoids exposing full patient name in donor view)
      patientName: `Protected Patient Ref (${requestId})`,
      hospitalName,
      reportingLocation,
      scheduledAt,
      preparationInstructions,
      ...(coordinatorNotes ? { coordinatorNotes } : {}),
      donorConfirmed: Boolean(existing?.donorConfirmed),
      status: existing?.donorConfirmed ? "confirmed" : "scheduled",
      createdBy: authUserId,
      ...(orgId ? { organizationId: orgId, orgId } : {}),
      ...(siteId ? { siteId } : {}),
      isDemo: Boolean((reqRecord as any).isDemo),
      ...(Boolean((reqRecord as any).isSynthetic) ? { isSynthetic: true } : {}),
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso,
    };

    await db.collection("appointments").updateOne(
      { appointmentId },
      { $set: apptDoc },
      { upsert: true }
    );

    const notifResult = await createInAppNotificationIdempotent(db, {
      dedupKey: `APPOINTMENT_DETAILS:${requestId}:${donorId}:${scheduledAt}`,
      userId: donorId,
      recipientRole: "donor",
      organizationId: orgId,
      orgId,
      siteId,
      isDemo: Boolean((reqRecord as any).isDemo),
      ...(Boolean((reqRecord as any).isSynthetic) ? { isSynthetic: true } : {}),
      type: "APPOINTMENT_DETAILS",
      title: `Donation Appointment & Preparation Details (${requestId})`,
      message: `Scheduled at ${hospitalName} (${reportingLocation}) for ${new Date(scheduledAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST. Review hospital-approved preparation instructions.`,
      requestId,
      relatedEntityId: appointmentId,
      metadata: {
        appointmentId,
        requestId,
        hospitalName,
        reportingLocation,
        scheduledAt,
        preparationInstructions,
      },
    });

    const { patientName: _omitted, ...safeAppt } = apptDoc;
    return Response.json(
      {
        success: true,
        message: "Appointment details and hospital-approved preparation instructions saved.",
        appointment: safeAppt,
        notificationCreated: notifResult.created,
      },
      { status: 200 }
    );
  } catch (err: any) {
    const isDbError =
      err?.name === "DatabasePersistenceUnavailableError" ||
      err?.name === "CoordinationPersistenceUnavailableError";
    return Response.json(
      { success: false, error: isDbError ? err.message : err?.message || "Failed to save appointment details" },
      { status: isDbError ? 503 : 500 }
    );
  }
}
