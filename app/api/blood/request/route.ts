import crypto from "node:crypto";
import { getDb, getPersistentDb, runWithMongoTransactionIfSupported } from "../../../../lib/mongodb.ts";
import { getCoordinationEngine, type ActorContext } from "../../../../lib/coordination/engine.ts";
import { ABO_COMPATIBILITY_TABLE } from "../../../../lib/coordination/types.ts";
import type { BloodRequestInput } from "../../../../lib/coordination/types.ts";
import { authorizeRequest, verifyAuth, hashPassword, verifyPassword, signJWT, JWT_SECRET } from "../../../../lib/auth.ts";
import { extractScope, isCoordinatorScopeAuthorized, resolveCoordinatorScope } from "../../../../lib/authorization/ownership.ts";
import { createAndSendVerification } from "../../../../lib/email/verification.ts";

const CITY_COORDS: Record<string, { lat: number; lon: number }> = {
  hyderabad: { lat: 17.385, lon: 78.4867 },
  secunderabad: { lat: 17.4399, lon: 78.4983 },
  warangal: { lat: 17.9784, lon: 79.5941 },
  mumbai: { lat: 19.076, lon: 72.8777 },
  pune: { lat: 18.5204, lon: 73.8567 },
  bangalore: { lat: 12.9716, lon: 77.5946 },
  bengaluru: { lat: 12.9716, lon: 77.5946 },
  chennai: { lat: 13.0827, lon: 80.2707 },
  delhi: { lat: 28.7041, lon: 77.1025 },
  kolkata: { lat: 22.5726, lon: 88.3639 },
  ahmedabad: { lat: 23.0225, lon: 72.5714 },
  jaipur: { lat: 26.9124, lon: 75.7873 },
  lucknow: { lat: 26.8467, lon: 80.9462 },
  nagpur: { lat: 21.1458, lon: 79.0882 },
  visakhapatnam: { lat: 17.6868, lon: 83.2185 },
  vijayawada: { lat: 16.5062, lon: 80.648 },
  karimnagar: { lat: 18.4386, lon: 79.1288 },
  nizamabad: { lat: 18.6725, lon: 78.0941 },
};

function normalizeBloodGroup(bg: string): string {
  if (!bg) return "";
  let cleaned = bg.trim().toUpperCase()
    .replace(/\s*POSITIVE|\+VE/g, "+")
    .replace(/\s*NEGATIVE|-VE/g, "-")
    .replace(/\s+/g, "");
  return cleaned;
}

let patientIndexesEnsured = false;

async function ensurePatientSignupIndexes(db: any): Promise<void> {
  if (patientIndexesEnsured || db?.isInMemory) return;
  const col = db.collection("patients");
  if (typeof col?.createIndex !== "function") return;
  patientIndexesEnsured = true;
  await Promise.all([
    col.createIndex(
      { email: 1 },
      { unique: true, partialFilterExpression: { email: { $gt: "" } } }
    ).catch(() => {}),
    col.createIndex(
      { phone: 1 },
      { unique: true, partialFilterExpression: { phone: { $gt: "" } } }
    ).catch(() => {}),
  ]);
}

function isDuplicateKeyError(err: any): boolean {
  return err?.code === 11000 || /E11000/i.test(String(err?.message || ""));
}

export async function POST(request: Request) {
  let isNewSignupForError = false;
  try {
    let body: any;
    try {
      body = await request.json();
    } catch {
      return Response.json(
        { success: false, error: "Invalid JSON payload" },
        { status: 400 }
      );
    }

    const {
      firstName,
      lastName,
      dob,
      gender,
      address,
      phone,
      email,
      parentName,
      parentPhone,
      diagnosis,
      bloodGroup,
      transfusionFreq,
      hospital,
      hematologist,
      lastHb,
      medications,
      complication,
      emergencyName,
      emergencyPhone,
      emergencyRelation,
      donorCount,
      unitsRequired,
      urgency,
      notif,
      consent1,
      consent2,
      patientId: customPatientId,
      password
    } = body;

    // This endpoint supports first-time patient signup. Existing patient records
    // can only submit another request after authenticating as that patient.
    const auth = await verifyAuth(request);
    const authenticatedUser = auth.authenticated ? auth.user : null;
    if (auth.authenticated && !authenticatedUser) {
      return Response.json({ success: false, error: "Authentication required" }, { status: 401 });
    }
    const hasAuthHeader = !!request.headers.get("authorization");
    const hasAuthCookie = /(?:^|;\s*)raksha_token=/.test(request.headers.get("cookie") || "");
    if ((hasAuthHeader || hasAuthCookie) && !auth.authenticated) {
      return Response.json({ success: false, error: "Authentication required" }, { status: 401 });
    }
    if (authenticatedUser && authenticatedUser.role !== "patient") {
      return Response.json({ success: false, error: "Forbidden: patient access required" }, { status: 403 });
    }

    // 1. Validate required fields
    if (!firstName || !lastName || !phone || !bloodGroup || !address) {
      return Response.json(
        { success: false, error: "Missing required fields (Name, Phone, Blood Group, Address)" },
        { status: 400 }
      );
    }

    const normalizedBg = normalizeBloodGroup(bloodGroup);
    if (!ABO_COMPATIBILITY_TABLE[normalizedBg]) {
      return Response.json(
        {
          success: false,
          error: `Invalid blood group '${bloodGroup}'. Must be one of: ${Object.keys(ABO_COMPATIBILITY_TABLE).join(", ")}`
        },
        { status: 400 }
      );
    }

    const db = await getPersistentDb();
    
    // Resolve city and coordinates
    const city = address.split(",").pop()?.trim() || "Hyderabad";
    const cityKey = city.toLowerCase();
    const coords = CITY_COORDS[cityKey];
    if (!coords) return Response.json({ success: false, error: "A supported city is required; location cannot be inferred" }, { status: 400 });

    // 2. Resolve patient identity from the verified session, or create a new
    // account only when email/password are supplied and the identifiers are unused.
    const cleanPhone = phone.trim();
    const cleanEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
    let patientId: string;
    let patientRecord: any = null;
    const isNewSignup = !authenticatedUser;
    isNewSignupForError = isNewSignup;

    if (isNewSignup) {
      if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || typeof password !== "string" || password.length < 8) {
        return Response.json({ success: false, error: "A valid email and password of at least 8 characters are required to register" }, { status: 400 });
      }
      const existing = await db.collection("patients").findOne({ $or: [{ email: cleanEmail }, { phone: cleanPhone }] });
      if (existing) {
        const matchingIdentifiers = existing.email === cleanEmail && existing.phone === cleanPhone;
        const resumable = existing.signupStatus === "request_pending" && matchingIdentifiers &&
          await verifyPassword(password, existing.passwordHash);
        if (!resumable) {
          return Response.json({ success: false, error: "An account already exists for this email or phone. Sign in to continue." }, { status: 409 });
        }
        patientRecord = existing;
        patientId = existing.patientId;
      } else {
        const signupKey = crypto.createHmac("sha256", JWT_SECRET)
          .update(`${cleanEmail}|${cleanPhone}`)
          .digest("hex");
        patientId = `RKSH-${signupKey.slice(0, 20).toUpperCase()}`;
      }
    } else {
      patientId = authenticatedUser.userId;
      if (customPatientId && customPatientId !== patientId) {
        return Response.json({ success: false, error: "Forbidden: patient requests must use the authenticated patient identity" }, { status: 403 });
      }
      patientRecord = await db.collection("patients").findOne({ patientId });
      if (!patientRecord) {
        return Response.json({ success: false, error: "Patient record not found for authenticated request" }, { status: 404 });
      }
      if (Boolean(authenticatedUser.isDemo) !== Boolean(patientRecord?.isDemo)) {
        return Response.json({ success: false, error: "Forbidden: demo/production boundary mismatch" }, { status: 403 });
      }
    }

    // 3. Build the new patient profile. Authenticated patient profiles are read-only here.
    const reportedComplications = Array.isArray(complication)
      ? complication
      : complication
      ? [String(complication)]
      : [];

    const patientDoc = {
      patientId,
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      phone: cleanPhone,
      email: cleanEmail,
      bloodGroup: normalizedBg,
      rhFactor: normalizedBg.includes("+") ? "Positive" : "Negative",
      blood_group: normalizedBg.includes("+") ? `${normalizedBg[0]} Positive` : `${normalizedBg[0]} Negative`,
      city,
      state: "",
      latitude: coords.lat,
      longitude: coords.lon,
      dob: dob || "",
      gender: gender || "",
      diagnosis: diagnosis || null,
      transfusionCount: donorCount === undefined || donorCount === null || donorCount === "" ? null : (parseInt(donorCount) || 0),
      transfusionFreq: transfusionFreq || null,
      hospital: hospital || null,
      hematologist: hematologist || null,
      medications: medications || "",
      parentName: parentName || "",
      parentPhone: parentPhone || "",
      emergencyName: emergencyName || "",
      emergencyPhone: emergencyPhone || "",
      emergencyRelation: emergencyRelation || "",
      antibodyHistory: null,
      antibodyHistorySource: "not_recorded",
      complication: reportedComplications,
      assignedDonors: [],
      hemoglobinHistory: lastHb !== undefined && lastHb !== null && lastHb !== "" && Number.isFinite(Number(lastHb))
        ? [{ measurementDate: null, hb: Number(lastHb), recordedAt: new Date().toISOString(), source: "patient_self_reported", verified: false }]
        : [],
      notif: notif || ["sms", "whatsapp"],
      consent1: !!consent1,
      consent2: !!consent2,
      isActive: true,
      ...(isNewSignup && !patientRecord ? { passwordHash: await hashPassword(password) } : {}),
      updatedAt: new Date().toISOString()
    };

    if (isNewSignup && !hospital?.trim()) {
      return Response.json({ success: false, error: "Hospital is required to create the initial coordination request" }, { status: 400 });
    }

    await ensurePatientSignupIndexes(db);

    const units = Math.max(1, parseInt(unitsRequired) || parseInt(donorCount) || 1);
    const standardUrgency = (urgency === "CRITICAL" || urgency === "URGENT") ? urgency : "ROUTINE";
    const engine = getCoordinationEngine();

    let earlyResponse: Response | null = null;
    let record: any = null;
    let emailVerification: { required: boolean; verified: boolean; expiresAt?: string; devCode?: string; deliveryDeferred?: boolean } | undefined;

    await runWithMongoTransactionIfSupported(async (session) => {
      const sessionOpt = session ? { session } : undefined;
      if (isNewSignup && !patientRecord) {
        const signupKey = crypto.createHmac("sha256", JWT_SECRET)
          .update(`${cleanEmail}|${cleanPhone}`)
          .digest("hex");
        const stableRequestId = `REQ-INITIAL-${signupKey.slice(0, 24).toUpperCase()}`;
        patientRecord = {
          ...patientDoc,
          _id: `patient-signup-${signupKey}`,
          emailVerified: false,
          emailVerifiedAt: null,
          signupStatus: "request_pending",
          initialRequestId: stableRequestId,
          createdAt: new Date().toISOString()
        };
        let reservation: any;
        try {
          reservation = await db.collection("patients").updateOne(
            { _id: patientRecord._id },
            { $setOnInsert: patientRecord },
            session ? { upsert: true, session } : { upsert: true }
          );
        } catch (err: any) {
          if (isDuplicateKeyError(err)) {
            earlyResponse = Response.json({ success: false, error: "An account already exists for this email or phone. Sign in to continue." }, { status: 409 });
            return;
          }
          throw err;
        }
        if (reservation?.acknowledged === false) throw new Error("Patient signup reservation was not acknowledged");
        if (!reservation?.upsertedCount) {
          earlyResponse = Response.json({ success: false, error: "An account already exists for this email or phone. Sign in to continue." }, { status: 409 });
          return;
        }
        patientRecord = await db.collection("patients").findOne({ _id: patientRecord._id }, sessionOpt);
        if (!patientRecord) throw new Error("Patient signup reservation could not be read back");
        if (patientRecord.email !== cleanEmail || patientRecord.phone !== cleanPhone) {
          earlyResponse = Response.json({ success: false, error: "An account already exists for this email or phone. Sign in to continue." }, { status: 409 });
          return;
        }
        patientId = patientRecord.patientId;
      } else if (isNewSignup) {
        // A prior attempt reserved this account before request persistence failed.
        // Retry resumes the same patient and stable initial request identity.
        patientRecord = await db.collection("patients").findOne({ patientId }, sessionOpt);
        if (!patientRecord || patientRecord.signupStatus !== "request_pending") {
          earlyResponse = Response.json({ success: false, error: "Signup recovery is unavailable; sign in or contact support." }, { status: 409 });
          return;
        }
      }

      // 4. Duplicate Request Protection & Initial Request Recovery via Coordination Engine Store
      const hasPendingInitialSignup =
        patientRecord?.signupStatus === "request_pending" &&
        typeof patientRecord?.initialRequestId === "string" &&
        patientRecord.initialRequestId.length > 0;
      const initialRequestId = (isNewSignup || hasPendingInitialSignup) ? patientRecord.initialRequestId : undefined;
      const recoveredInitialRequest = initialRequestId
        ? await engine.getStore().getRequest(initialRequestId)
        : null;
      const existingRequests = recoveredInitialRequest ? [] : await engine.getStore().listRequests();
      const activeDuplicate = existingRequests.find((r) =>
        r.input.patientId === patientId &&
        r.status !== "COMPLETED" &&
        r.status !== "CANCELLED" &&
        r.status !== "COORDINATOR_REJECTED" &&
        r.input.bloodGroup === normalizedBg
      );

      if (activeDuplicate) {
        earlyResponse = Response.json({
          success: false,
          error: "Duplicate request: An active blood request already exists for this patient",
          requestId: activeDuplicate.requestId,
          status: activeDuplicate.status,
          request: activeDuplicate
        }, { status: 409 });
        return;
      }

      // 5. Create Blood Request conforming strictly to BloodRequestRecord schema
      // For authenticated requests, use clinical and identity values from the
      // stored patient record instead of accepting a body-supplied identity.
      const requestBloodGroup = isNewSignup ? normalizedBg : normalizeBloodGroup(patientRecord.bloodGroup || patientRecord.blood_group || "");
      if (!ABO_COMPATIBILITY_TABLE[requestBloodGroup]) {
        earlyResponse = Response.json({ success: false, error: "Patient record has an invalid blood group; coordinator review is required" }, { status: 409 });
        return;
      }
      const requestCity = isNewSignup ? city : (patientRecord.city || city);
      const requestHospital = isNewSignup ? (patientRecord.hospital || hospital || "") : (patientRecord.hospital || hospital || "");
      const hasCoordinatorRecordedAntibodies = Array.isArray(patientRecord.antibodyHistory) && patientRecord.antibodyHistorySource === "coordinator_recorded";
      const requestAntibodies = hasCoordinatorRecordedAntibodies ? patientRecord.antibodyHistory : undefined;

      const requestInput: BloodRequestInput = {
        patientId,
        patientName: isNewSignup ? `${firstName} ${lastName}`.trim() : `${patientRecord.firstName || ""} ${patientRecord.lastName || ""}`.trim(),
        bloodGroup: requestBloodGroup,
        city: requestCity,
        latitude: isNewSignup ? coords.lat : patientRecord.latitude,
        longitude: isNewSignup ? coords.lon : patientRecord.longitude,
        unitsRequired: units,
        urgency: standardUrgency,
        diagnosis: isNewSignup ? (diagnosis || null) : (patientRecord.diagnosis || diagnosis || null),
        hospital: requestHospital,
        hematologist: isNewSignup ? (hematologist || null) : (patientRecord.hematologist || null),
        antibodyHistory: requestAntibodies,
        antibodyHistoryStatus: hasCoordinatorRecordedAntibodies ? "recorded" : "not_recorded"
      };

      const patientScope = extractScope(patientRecord);
      const authScope = authenticatedUser ? extractScope(authenticatedUser) : { orgId: null, siteId: null };
      const effectiveOrgId = patientScope.orgId || authScope.orgId;
      const effectiveSiteId = patientScope.siteId || authScope.siteId;
      const isDemoActor = Boolean(authenticatedUser?.isDemo || patientRecord?.isDemo);

      const actor: ActorContext = {
        userId: authenticatedUser?.userId ?? patientId,
        role: "patient",
        email: authenticatedUser?.email ?? cleanEmail,
        ...(effectiveOrgId ? { organizationId: effectiveOrgId, orgId: effectiveOrgId } : {}),
        ...(effectiveSiteId ? { siteId: effectiveSiteId } : {}),
        ...(isDemoActor ? { isDemo: true } : {}),
      };

      record = recoveredInitialRequest || await engine.createRequest(requestInput, actor, initialRequestId);

      if (isNewSignup || hasPendingInitialSignup) {
        const completion = await db.collection("patients").updateOne(
          { patientId, signupStatus: "request_pending", initialRequestId },
          { $set: { signupStatus: "complete", initialRequestCompletedAt: new Date().toISOString() } },
          sessionOpt
        );
        if (completion?.acknowledged === false) {
          throw new Error("Patient signup completion was not acknowledged");
        }
        if (completion?.matchedCount === 0) {
          const latestPatient = await db.collection("patients").findOne({ patientId }, sessionOpt);
          if (latestPatient?.signupStatus === "complete") {
            earlyResponse = Response.json({
              success: false,
              error: "Duplicate request: An active blood request already exists for this patient",
              requestId: record.requestId,
              status: record.status,
              request: record
            }, { status: 409 });
            return;
          }
          throw new Error("Patient signup completion was not acknowledged");
        }
      }
    });

    if (earlyResponse) return earlyResponse;

    if (isNewSignup) {
      try {
        const verification = await createAndSendVerification(db, {
          email: cleanEmail,
          userId: patientId,
          role: "patient",
          name: `${firstName} ${lastName}`.trim(),
        });
        emailVerification = {
          required: true,
          verified: false,
          expiresAt: verification.expiresAt,
          ...(verification.devCode ? { devCode: verification.devCode } : {}),
        };
      } catch {
        console.warn("Patient verification email dispatch deferred after signup completion.");
        emailVerification = {
          required: true,
          verified: false,
          deliveryDeferred: true,
        };
      }
    }

    const response = Response.json({
      success: true,
      requestId: record.requestId,
      patientId,
      status: record.status,
      request: record,
      user: isNewSignup ? {
        userId: patientId,
        email: cleanEmail,
        phone: cleanPhone,
        role: "patient",
        name: `${firstName} ${lastName}`.trim(),
        emailVerified: false,
      } : {
        userId: authenticatedUser?.userId ?? patientId,
        email: authenticatedUser?.email ?? cleanEmail,
        phone: authenticatedUser?.phone ?? cleanPhone,
        role: "patient",
        name: authenticatedUser?.name ?? `${firstName} ${lastName}`.trim(),
        emailVerified: Boolean(patientRecord?.emailVerified),
      },
      ...(emailVerification ? { emailVerification } : {}),
      message: isNewSignup
        ? "Patient account registered and coordination blood request created successfully"
        : "Coordination blood request created successfully"
    }, { status: 201 });

    if (isNewSignup) {
      const token = signJWT({
        userId: patientId,
        email: cleanEmail,
        phone: cleanPhone,
        role: "patient",
        name: `${firstName} ${lastName}`.trim()
      }, JWT_SECRET, 7 * 24 * 3600);
      response.headers.set("Set-Cookie", `raksha_token=${token}; Path=/; Max-Age=${7 * 24 * 60 * 60}; HttpOnly; SameSite=Lax${process.env.NODE_ENV === "production" ? "; Secure" : ""}`);
    }
    return response;

  } catch (err: any) {
    console.error("Patient registration or blood request failed; persistent storage was not confirmed.");
    const isDbError = err.name === "DatabaseConnectionError" || err.name === "DatabasePersistenceUnavailableError" || err.name === "CoordinationPersistenceUnavailableError" || (err.message && err.message.includes("DatabaseConnectionError"));
    const statusCode = isNewSignupForError || isDbError ? 503 : (err.message && err.message.includes("Invalid")) ? 400 : 500;

    return Response.json(
      { success: false, error: isDbError ? "Persistent storage unavailable; no request was confirmed." : "Request could not be completed." },
      { status: statusCode }
    );
  }
}

export async function GET(request: Request) {
  const auth = await authorizeRequest(request, ["patient", "coordinator"]);
  if (auth.errorResponse) return auth.errorResponse;
  try {
    const url = new URL(request.url);
    const requestedPatientId = url.searchParams.get("patientId");
    if (auth.user.role === "patient" && requestedPatientId && requestedPatientId !== auth.user.userId) {
      return Response.json({ success: false, error: "Forbidden: patients may only view their own requests" }, { status: 403 });
    }
    const engine = getCoordinationEngine();
    const requests = await engine.getStore().listRequests();

    const demoScoped = requests.filter((r) => Boolean((r as any).isDemo) === Boolean(auth.user.isDemo));
    const db = await getPersistentDb();
    const coordinatorScope =
      auth.user.role === "coordinator" ? await resolveCoordinatorScope(auth.user, db) : null;

    const patientId = auth.user.role === "patient" ? auth.user.userId : requestedPatientId;
    const filtered = demoScoped.filter((r) => {
      if (patientId && r.input.patientId !== patientId) return false;
      if (coordinatorScope && (coordinatorScope.orgId || coordinatorScope.siteId)) {
        return isCoordinatorScopeAuthorized({ ...coordinatorScope, isDemo: Boolean(auth.user.isDemo) }, extractScope(r));
      }
      return true;
    });

    return Response.json({
      success: true,
      count: filtered.length,
      requests: filtered
    });
  } catch (err: any) {
    return Response.json({
      success: false,
      error: "Unable to read persisted blood requests."
    }, { status: err?.name === "CoordinationPersistenceUnavailableError" ? 503 : 500 });
  }
}
