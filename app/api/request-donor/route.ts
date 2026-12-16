import { getPersistentDb } from "../../../lib/mongodb.ts";
import { getCoordinationEngine, type ActorContext } from "../../../lib/coordination/engine.ts";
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

    const patientName = `${patient.firstName || ""} ${patient.lastName || ""}`.trim();
    const storedBlood = patient.bloodGroup || patient.blood_group || patient.bloodType || "";
    const normalizedBg = normalizeBloodGroup(storedBlood);
    const rawCity = patient.city || "";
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

    const requestInput: BloodRequestInput = {
      patientId,
      patientName: patientName || "Emergency Patient",
      bloodGroup: normalizedBg,
      city: rawCity,
      unitsRequired: 1,
      urgency: "CRITICAL",
      hospital: hospital || "Emergency Care Unit",
      diagnosis: patient.diagnosis || diagnosis || "Thalassemia Major (Emergency)",
      ...(hasCoordinatorRecordedAntibodies ? { antibodyHistory: patient.antibodyHistory } : {}),
      antibodyHistoryStatus: hasCoordinatorRecordedAntibodies ? "recorded" : "not_recorded",
      antibodyHistorySource: hasCoordinatorRecordedAntibodies ? patient.antibodyHistorySource : "not_recorded",
    };

    const actor: ActorContext = {
      userId: auth.user.userId,
      role: auth.user.role as "patient" | "coordinator"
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
        role: "system"
      });
      matchedRecord.isEscalated = true;
      matchedRecord.escalationReason = "Emergency SOS Alert: Immediate blood requirement triggered";
      await store.saveRequest(matchedRecord);
    } catch (matchErr) {
      console.warn("Auto-matching on emergency SOS fallback:", matchErr);
    }

    // 7. Notification Provider Status (Honest Reporting)
    const hasLiveTwilio = !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN);
    const notificationReport = hasLiveTwilio
      ? { provider: "twilio", status: "configured", message: "Live SMS gateway active" }
      : { provider: "mock", status: "mocked", message: "Local mock provider used. Live Twilio credentials unconfigured." };

    return Response.json({
      success: true,
      requestId: matchedRecord.requestId,
      patientId,
      status: matchedRecord.status,
      urgency: "CRITICAL",
      isEscalated: true,
      notification: notificationReport,
      request: matchedRecord,
      message: `Emergency SOS triggered successfully with CRITICAL urgency. Notification: ${notificationReport.status}`
    }, { status: 201 });

  } catch (err: any) {
    console.error("Emergency SOS failed; persistent storage was not confirmed.");
    return Response.json(
      { success: false, error: err?.name === "DatabasePersistenceUnavailableError" || err?.name === "CoordinationPersistenceUnavailableError" ? "Persistent storage unavailable; no emergency request was confirmed." : "Emergency SOS could not be completed." },
      { status: err?.name === "DatabasePersistenceUnavailableError" || err?.name === "CoordinationPersistenceUnavailableError" ? 503 : 500 }
    );
  }
}
