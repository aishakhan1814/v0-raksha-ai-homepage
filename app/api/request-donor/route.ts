import { getPersistentDb } from "../../../lib/mongodb.ts";
import {
  getCoordinationEngine,
  resolvePatientMatchCoordinates,
  type ActorContext,
} from "../../../lib/coordination/engine.ts";
import {
  extractNonEmptyString,
  extractScope,
  isCoordinatorAuthorizedForRecord,
  resolveCoordinatorScope,
} from "../../../lib/authorization/ownership.ts";
import { ABO_COMPATIBILITY_TABLE } from "../../../lib/coordination/types.ts";
import type { BloodRequestInput } from "../../../lib/coordination/types.ts";
import { authorizeRequest } from "../../../lib/auth.ts";

function normalizeBloodGroup(bg: string): string {
  if (!bg) return "";
  let cleaned = bg.trim().toUpperCase()
    .replace(/\s*POSITIVE|\+VE/g, "+")
    .replace(/\s*NEGATIVE|-VE/g, "-")
    .replace(/\s+/g, "");
  return cleaned;
}

export async function POST(req: Request) {
  const auth = await authorizeRequest(req, ["patient", "coordinator"]);
  if (auth.errorResponse) return auth.errorResponse;
  try {
    let body: any;
    try {
      body = await req.json();
    } catch {
      return Response.json(
        { success: false, error: "Invalid JSON body" },
        { status: 400 }
      );
    }

    const {
      patientId: explicitPatientId,
      patientName: explicitPatientName,
      donorId,
      donorName,
      patientBloodGroup,
      bloodGroup,
      patientCity,
      city,
      latitude: explicitLat,
      longitude: explicitLon,
      hospital,
      diagnosis,
      phoneOverride,
      antibodyHistory
    } = body;

    const engine = getCoordinationEngine();
    const store = engine.getStore();
    const db = await getPersistentDb();

    // Resolve patient ownership from the signed session, never from body fields.
    const patientId = auth.user.role === "patient" ? auth.user.userId : explicitPatientId;
    if (!patientId || (auth.user.role === "patient" && explicitPatientId && explicitPatientId !== patientId)) {
      return Response.json({ success: false, error: "Forbidden: SOS must target the authenticated patient" }, { status: 403 });
    }
    const patient = await db.collection("patients").findOne({ patientId });
    if (!patient) {
      return Response.json({ success: false, error: "Patient record not found for SOS request" }, { status: 404 });
    }

    if (Boolean(auth.user.isDemo) !== Boolean(patient?.isDemo)) {
      return Response.json(
        { success: false, error: "Forbidden: demo/production boundary mismatch for patient SOS" },
        { status: 403 }
      );
    }

    let coordinatorScope: { orgId: string | null; siteId: string | null } | null = null;
    if (auth.user.role === "coordinator") {
      coordinatorScope = await resolveCoordinatorScope(auth.user, db);
      const patientScope = extractScope(patient);
      if (
        (coordinatorScope.orgId || coordinatorScope.siteId) &&
        (patientScope.orgId || patientScope.siteId) &&
        !isCoordinatorAuthorizedForRecord({ ...coordinatorScope, isDemo: Boolean(auth.user.isDemo) }, patient)
      ) {
        return Response.json({ success: false, error: "Forbidden: patient outside coordinator scope" }, { status: 403 });
      }
    }

    const patientName = `${patient.firstName || ""} ${patient.lastName || ""}`.trim();
    const storedBlood = patient.bloodGroup || patient.blood_group || patient.bloodType || "";
    const normalizedBg = normalizeBloodGroup(storedBlood);
    const storedCity = typeof patient.city === "string" ? patient.city.trim() : "";
    const suppliedCity =
      extractNonEmptyString(patientCity) || extractNonEmptyString(city) || "";
    const suppliedLat =
      typeof explicitLat === "number" && Number.isFinite(explicitLat) ? explicitLat : undefined;
    const suppliedLon =
      typeof explicitLon === "number" && Number.isFinite(explicitLon) ? explicitLon : undefined;
    const storedLat =
      typeof patient.latitude === "number" && Number.isFinite(patient.latitude)
        ? patient.latitude
        : undefined;
    const storedLon =
      typeof patient.longitude === "number" && Number.isFinite(patient.longitude)
        ? patient.longitude
        : undefined;

    const storedResolved = storedCity
      ? resolvePatientMatchCoordinates(storedCity, storedLat, storedLon)
      : null;
    const suppliedResolved = suppliedCity || (suppliedLat !== undefined && suppliedLon !== undefined)
      ? resolvePatientMatchCoordinates(suppliedCity, suppliedLat, suppliedLon)
      : null;

    const rawCity = storedResolved
      ? storedCity
      : suppliedResolved && suppliedCity
        ? suppliedCity
        : storedCity || suppliedCity;
    const resolvedLat = storedResolved
      ? storedLat
      : suppliedResolved
        ? (suppliedLat ?? suppliedResolved.lat)
        : storedLat;
    const resolvedLon = storedResolved
      ? storedLon
      : suppliedResolved
        ? (suppliedLon ?? suppliedResolved.lon)
        : storedLon;

    if (!ABO_COMPATIBILITY_TABLE[normalizedBg] || !rawCity) {
      return Response.json({ success: false, error: "Patient record requires a valid blood group and city before SOS" }, { status: 409 });
    }
    const requestedBlood = patientBloodGroup || bloodGroup;
    if (auth.user.role === "patient" && requestedBlood && normalizeBloodGroup(requestedBlood) !== normalizedBg) {
      return Response.json({ success: false, error: "SOS blood group must match the authenticated patient record" }, { status: 403 });
    }

    // 3. Duplicate SOS Protection: Check for recent active CRITICAL request
    const existingRequests = await store.listRequests();
    const nowMs = Date.now();
    const activeDuplicate = existingRequests.find((r) =>
      r.input.patientId === patientId &&
      r.input.urgency === "CRITICAL" &&
      r.status !== "COMPLETED" &&
      r.status !== "CANCELLED" &&
      r.status !== "COORDINATOR_REJECTED" &&
      (nowMs - new Date(r.createdAt).getTime()) < 120000 // 2-minute suppression window
    );

    if (activeDuplicate) {
      return Response.json({
        success: false,
        error: "Duplicate emergency SOS: An active CRITICAL request is already in progress for this patient",
        requestId: activeDuplicate.requestId,
        status: activeDuplicate.status,
        request: activeDuplicate
      }, { status: 409 });
    }

    const rawBodyAbSource = typeof body?.antibodyHistorySource === "string"
      ? body.antibodyHistorySource.trim().toLowerCase()
      : "";
    if (
      auth.user.role !== "coordinator" &&
      (rawBodyAbSource === "coordinator_recorded" || rawBodyAbSource === "clinician_verified")
    ) {
      return Response.json(
        { success: false, error: "Forbidden: caller cannot assert verified antibody provenance in SOS payload" },
        { status: 403 }
      );
    }

    // 4. Create CRITICAL Blood Request via Coordination Engine
    const persistedAbStatus = typeof patient.antibodyHistoryStatus === "string"
      ? patient.antibodyHistoryStatus.trim().toLowerCase()
      : "";
    const hasCoordinatorRecordedAntibodies =
      persistedAbStatus !== "not_recorded" &&
      persistedAbStatus !== "unknown" &&
      persistedAbStatus !== "unresolved" &&
      Array.isArray(patient.antibodyHistory) &&
      (patient.antibodyHistorySource === "coordinator_recorded" ||
        patient.antibodyHistorySource === "clinician_verified");

    const resolvedScope = {
      orgId:
        extractScope(patient).orgId ||
        coordinatorScope?.orgId ||
        extractScope(auth.user).orgId,
      siteId:
        extractScope(patient).siteId ||
        coordinatorScope?.siteId ||
        extractScope(auth.user).siteId,
      isDemo: Boolean(auth.user.isDemo || patient?.isDemo),
    };

    const requestInput: BloodRequestInput = {
      patientId,
      patientName: patientName || "Emergency Patient",
      bloodGroup: normalizedBg,
      city: rawCity,
      ...(resolvedLat !== undefined && resolvedLon !== undefined
        ? { latitude: resolvedLat, longitude: resolvedLon }
        : {}),
      unitsRequired: 1,
      urgency: "CRITICAL",
      hospital: extractNonEmptyString(hospital) || extractNonEmptyString(patient.hospital) || "Emergency Care Unit",
      diagnosis: patient.diagnosis || diagnosis || "Thalassemia Major (Emergency)",
      ...(hasCoordinatorRecordedAntibodies ? { antibodyHistory: patient.antibodyHistory } : {}),
      antibodyHistoryStatus: hasCoordinatorRecordedAntibodies ? "recorded" : "not_recorded",
      antibodyHistorySource: hasCoordinatorRecordedAntibodies ? patient.antibodyHistorySource : "not_recorded",
    };

    const actor: ActorContext = {
      userId: auth.user.userId,
      role: auth.user.role as "patient" | "coordinator",
      ...(resolvedScope.orgId ? { organizationId: resolvedScope.orgId, orgId: resolvedScope.orgId } : {}),
      ...(resolvedScope.siteId ? { siteId: resolvedScope.siteId } : {}),
      ...(resolvedScope.isDemo ? { isDemo: true } : {}),
    };

    const record = await engine.createRequest(requestInput, actor);

    // 5. Mark as Escalated due to CRITICAL Emergency status
    record.isEscalated = true;
    record.escalationReason = "Emergency SOS Alert: Immediate blood requirement triggered";
    record.escalatedAt = new Date().toISOString();
    await store.saveRequest(record);

    // 6. Automatically generate matching candidates for coordinator review
    let matchedRecord = record;
    try {
      matchedRecord = await engine.generateMatches(record.requestId, {
        userId: "system-emergency-dispatcher",
        role: "system",
        ...(resolvedScope.orgId ? { organizationId: resolvedScope.orgId, orgId: resolvedScope.orgId } : {}),
        ...(resolvedScope.siteId ? { siteId: resolvedScope.siteId } : {}),
        ...(resolvedScope.isDemo ? { isDemo: true } : {}),
      });
      matchedRecord.isEscalated = true;
      matchedRecord.escalationReason = "Emergency SOS Alert: Immediate blood requirement triggered";
      await store.saveRequest(matchedRecord);
    } catch (matchErr: any) {
      console.warn("Auto-matching on emergency SOS fallback:", matchErr);
      const deferredActor: ActorContext = {
        userId: "system-emergency-dispatcher",
        role: "system",
        ...(resolvedScope.orgId ? { organizationId: resolvedScope.orgId, orgId: resolvedScope.orgId } : {}),
        ...(resolvedScope.siteId ? { siteId: resolvedScope.siteId } : {}),
        ...(resolvedScope.isDemo ? { isDemo: true } : {}),
      };
      const latestRecord = await engine
        .deferMatchingForReview(
          record.requestId,
          deferredActor,
          matchErr?.message || "Matching deferred to coordinator review"
        )
        .catch(async () => (await store.getRequest(record.requestId)) || record);
      latestRecord.isEscalated = true;
      latestRecord.escalationReason = "Emergency SOS Alert: Immediate blood requirement triggered";
      latestRecord.escalatedAt = latestRecord.escalatedAt || record.escalatedAt;
      await store.saveRequest(latestRecord);
      matchedRecord = latestRecord;
    }

    // 7. Notification Provider Status (Honest Reporting: SOS queues for review, zero automated donor outreach)
    const hasLiveTwilio = !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN);
    const notificationReport = hasLiveTwilio
      ? {
          provider: "twilio",
          status: "configured",
          notifiedCount: 0,
          message: "Live SMS gateway active; awaiting coordinator approval before donor outreach.",
        }
      : {
          provider: "mock",
          status: "mocked",
          notifiedCount: 0,
          message: "Local mock provider used; no donors notified automatically pending coordinator approval.",
        };

    return Response.json({
      success: true,
      requestId: matchedRecord.requestId,
      patientId,
      status: matchedRecord.status,
      urgency: "CRITICAL",
      isEscalated: true,
      notification: notificationReport,
      request: matchedRecord,
      message: `Emergency SOS request queued (${matchedRecord.requestId}, status: ${matchedRecord.status}). Notification: ${notificationReport.status} (awaiting coordinator review).`
    }, { status: 201 });

  } catch (err: any) {
    console.error("Emergency SOS failed; persistent storage was not confirmed.");
    return Response.json(
      { success: false, error: err?.name === "DatabasePersistenceUnavailableError" || err?.name === "CoordinationPersistenceUnavailableError" ? "Persistent storage unavailable; no emergency request was confirmed." : "Emergency SOS could not be completed." },
      { status: err?.name === "DatabasePersistenceUnavailableError" || err?.name === "CoordinationPersistenceUnavailableError" ? 503 : 500 }
    );
  }
}
