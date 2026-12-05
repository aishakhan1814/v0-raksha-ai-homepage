import crypto from "node:crypto";
import { connectToDatabase, DatabasePersistenceUnavailableError, getPersistentDb } from "../../../lib/mongodb.ts";
import { authorizeCoordinator, authorizeRequest } from "../../../lib/auth.ts";
import { isCoordinatorAuthorizedForRecord, resolveCoordinatorScope, sanitizePatientRecord } from "../../../lib/authorization/ownership.ts";
import { ABO_COMPATIBILITY_TABLE } from "../../../lib/coordination/types.ts";
import type { Document, WithId } from "mongodb";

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
  return bg.trim().toUpperCase()
    .replace(/\s*POSITIVE|\+VE/g, "+")
    .replace(/\s*NEGATIVE|-VE/g, "-")
    .replace(/\s+/g, "");
}

function isDuplicateKeyError(err: any): boolean {
  return err?.code === 11000 || /E11000/i.test(String(err?.message || ""));
}

let patientRegistryIndexesEnsured = false;

async function ensurePatientRegistryIndexes(db: any): Promise<void> {
  if (patientRegistryIndexesEnsured || db?.isInMemory) return;
  const col = db.collection("patients");
  if (typeof col?.createIndex !== "function") return;
  patientRegistryIndexesEnsured = true;
  await Promise.all([
    col.createIndex({ email: 1 }, { unique: true, partialFilterExpression: { email: { $gt: "" } } }).catch(() => {}),
    col.createIndex({ phone: 1 }, { unique: true, partialFilterExpression: { phone: { $gt: "" } } }).catch(() => {}),
  ]);
}

export async function GET(request: Request) {
  // Enforce role authorization: only coordinators and patients can call this endpoint
  const auth = await authorizeRequest(request, ["coordinator", "patient"]);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  try {
    const { db } = await connectToDatabase();
    const url = new URL(request.url);
    const requestedPatientId = url.searchParams.get("patientId")?.trim() || null;

    let query: any = {};

    if (auth.user.role === "patient") {
      // SEC-04 Strict Patient Isolation:
      // A patient may strictly access ONLY their own record.
      if (requestedPatientId && requestedPatientId !== auth.user.userId) {
        return Response.json(
          { success: false, error: "Access denied. Patients may only access their own medical records." },
          { status: 403 }
        );
      }
      query = { patientId: auth.user.userId };
    } else {
      // Coordinator: authorized to view registry within their org/site scope
      if (requestedPatientId) {
        query = { patientId: requestedPatientId };
      }
    }

    const patients = await db.collection("patients").find(query).toArray();

    let authorizedPatients = patients;
    if (auth.user.role === "patient") {
      authorizedPatients = patients.filter((p: any) => p.patientId === auth.user.userId);
    } else {
      const coordinatorScope = await resolveCoordinatorScope(auth.user, db);
      authorizedPatients = patients.filter((p: any) => isCoordinatorAuthorizedForRecord(coordinatorScope, p));
      if (requestedPatientId && patients.length > 0 && authorizedPatients.length === 0) {
        return Response.json({ success: false, error: "Forbidden" }, { status: 403 });
      }
    }

    // Remove MongoDB _id, password hashes, and sensitive internal fields
    const cleanPatients = authorizedPatients.map((p: WithId<Document>) => sanitizePatientRecord(p));

    return Response.json(cleanPatients);
  } catch (err: any) {
    console.error("API patients fetch failed:", err);
    return Response.json({ success: false, error: err.message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await authorizeCoordinator(request);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return Response.json({ success: false, error: "Invalid JSON payload" }, { status: 400 });
  }

  const firstName = typeof body?.firstName === "string" ? body.firstName.trim() : "";
  const lastName = typeof body?.lastName === "string" ? body.lastName.trim() : "";
  const phone = typeof body?.phone === "string" ? body.phone.trim() : "";
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const address = typeof body?.address === "string" ? body.address.trim() : "";
  const bloodGroup = normalizeBloodGroup(typeof body?.bloodGroup === "string" ? body.bloodGroup : "");

  if (!firstName || !lastName || !phone || !bloodGroup || !address) {
    return Response.json(
      { success: false, error: "Missing required fields (firstName, lastName, phone, bloodGroup, address)" },
      { status: 400 }
    );
  }
  if (!ABO_COMPATIBILITY_TABLE[bloodGroup]) {
    return Response.json(
      { success: false, error: `Invalid blood group '${body?.bloodGroup}'` },
      { status: 400 }
    );
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return Response.json({ success: false, error: "Invalid email address" }, { status: 400 });
  }

  const city = (typeof body?.city === "string" && body.city.trim())
    ? body.city.trim()
    : (address.split(",").pop()?.trim() || "");
  const coords = CITY_COORDS[city.toLowerCase()];
  if (!coords) {
    return Response.json(
      { success: false, error: "A supported city is required; location cannot be inferred" },
      { status: 400 }
    );
  }

  try {
    const db = await getPersistentDb();
    const coordinatorScope = await resolveCoordinatorScope(auth.user, db);
    if (!coordinatorScope.orgId && !coordinatorScope.siteId) {
      return Response.json(
        { success: false, error: "Forbidden: verifiable organization/site scope is required" },
        { status: 403 }
      );
    }

    await ensurePatientRegistryIndexes(db);

    const dupQuery: any[] = [{ phone }];
    if (email) dupQuery.push({ email });
    const existing = await db.collection("patients").findOne({ $or: dupQuery });
    if (existing) {
      return Response.json(
        { success: false, error: "A patient with this phone or email is already registered" },
        { status: 409 }
      );
    }

    const now = new Date().toISOString();
    const patientId = `RKSH-${crypto.randomBytes(5).toString("hex").toUpperCase()}`;
    const lastHbRaw = body?.lastHb;
    const hasValidHb = lastHbRaw !== undefined && lastHbRaw !== null && String(lastHbRaw).trim() !== "" && Number.isFinite(Number(lastHbRaw));

    const patientRecord = {
      patientId,
      firstName,
      lastName,
      phone,
      ...(email ? { email } : {}),
      dob: typeof body?.dob === "string" ? body.dob.trim() : "",
      gender: typeof body?.gender === "string" ? body.gender.trim() : "",
      address,
      city,
      state: typeof body?.state === "string" ? body.state.trim() : "",
      latitude: coords.lat,
      longitude: coords.lon,
      bloodGroup,
      rhFactor: bloodGroup.includes("+") ? "Positive" : "Negative",
      blood_group: bloodGroup.includes("+") ? `${bloodGroup[0]} Positive` : `${bloodGroup[0]} Negative`,
      parentName: typeof body?.parentName === "string" ? body.parentName.trim() : "",
      parentPhone: typeof body?.parentPhone === "string" ? body.parentPhone.trim() : "",
      diagnosis: typeof body?.diagnosis === "string" && body.diagnosis.trim() ? body.diagnosis.trim() : null,
      transfusionFreq: typeof body?.transfusionFreq === "string" && body.transfusionFreq.trim() ? body.transfusionFreq.trim() : null,
      hospital: typeof body?.hospital === "string" && body.hospital.trim() ? body.hospital.trim() : null,
      hematologist: typeof body?.hematologist === "string" && body.hematologist.trim() ? body.hematologist.trim() : null,
      medications: typeof body?.medications === "string" ? body.medications.trim() : "",
      antibodyHistory: null,
      antibodyHistorySource: "not_recorded",
      hemoglobinHistory: hasValidHb
        ? [{ measurementDate: null, hb: Number(lastHbRaw), recordedAt: now, source: "coordinator_entered", verified: false }]
        : [],
      ...(coordinatorScope.orgId ? { organizationId: coordinatorScope.orgId, orgId: coordinatorScope.orgId } : {}),
      ...(coordinatorScope.siteId ? { siteId: coordinatorScope.siteId } : {}),
      createdByCoordinatorId: auth.user.userId,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    };

    try {
      const result = await db.collection("patients").insertOne(patientRecord);
      if (result?.acknowledged === false) {
        return Response.json({ success: false, error: "Patient registration was not acknowledged" }, { status: 503 });
      }
    } catch (insertErr: any) {
      if (isDuplicateKeyError(insertErr)) {
        return Response.json(
          { success: false, error: "A patient with this phone or email is already registered" },
          { status: 409 }
        );
      }
      throw insertErr;
    }

    return Response.json(
      { success: true, patientId, patient: sanitizePatientRecord(patientRecord) },
      { status: 201 }
    );
  } catch (err: any) {
    if (err instanceof DatabasePersistenceUnavailableError) {
      return Response.json({ success: false, error: "Persistent storage unavailable" }, { status: 503 });
    }
    return Response.json({ success: false, error: "Failed to register patient" }, { status: 500 });
  }
}


