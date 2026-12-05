import crypto from "node:crypto";
import { authorizeRequest } from "../../../../../lib/auth.ts";
import { isCoordinatorAuthorizedForRecord, resolveCoordinatorScope } from "../../../../../lib/authorization/ownership.ts";
import { DatabasePersistenceUnavailableError, getPersistentDb } from "../../../../../lib/mongodb.ts";

type RouteContext = { params: Promise<{ patientId: string }> };
type TransfusionInput = {
  date: string;
  units?: number | null;
  hemoglobinBefore?: number | null;
  hemoglobinAfter?: number | null;
  donorId?: string | null;
  reaction?: boolean | null;
  center?: string | null;
  hospitalName?: string | null;
  outcome?: string | null;
};

function privateJson(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store, max-age=0, must-revalidate",
      Pragma: "no-cache",
      Vary: "Cookie",
    },
  });
}

function optionalNumber(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  return value;
}

function validDate(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && Number.isFinite(Date.parse(value));
}

function safeRecord(record: any) {
  return {
    id: String(record.transfusionId || record._id?.toString?.() || ""),
    category: "transfusion",
    date: typeof record.date === "string" ? record.date : null,
    units: typeof record.units === "number" ? record.units : null,
    hemoglobinBefore: typeof record.hemoglobinBefore === "number" ? record.hemoglobinBefore : null,
    hemoglobinAfter: typeof record.hemoglobinAfter === "number" ? record.hemoglobinAfter : null,
    donorId: typeof record.donorId === "string" ? record.donorId : null,
    reaction: typeof record.reaction === "boolean" ? record.reaction : null,
    center: typeof record.center === "string" ? record.center : typeof record.hospitalName === "string" ? record.hospitalName : null,
    outcome: typeof record.outcome === "string" ? record.outcome : null,
    recordedAt: typeof record.recordedAt === "string" ? record.recordedAt : typeof record.createdAt === "string" ? record.createdAt : null,
    recordedBy: typeof record.recordedBy === "string" ? record.recordedBy : null,
    source: typeof record.source === "string" ? record.source : "legacy_source_unknown",
    verified: record.verified === true,
  };
}

function safeHemoglobinMeasurement(measurement: any, index: number) {
  return {
    id: `hemoglobin-${index + 1}`,
    category: "hemoglobin_measurement",
    value: typeof measurement?.hb === "number" && Number.isFinite(measurement.hb) ? measurement.hb : null,
    measurementDate: typeof measurement?.measurementDate === "string" ? measurement.measurementDate : null,
    recordedAt: typeof measurement?.recordedAt === "string" ? measurement.recordedAt : null,
    source: measurement?.source === "patient_self_reported" ? "patient_self_reported" : "legacy_source_unknown",
    verification: measurement?.verified === true ? "verified" : "unverified",
  };
}

async function resolvePatientId(request: Request, params: RouteContext["params"]): Promise<{ patientId: string; user: any } | { response: Response }> {
  const auth = await authorizeRequest(request, ["patient", "coordinator"]);
  if (auth.errorResponse) return { response: privateJson({ success: false, error: "Authentication required" }, auth.errorResponse.status) };
  const { patientId: pathId } = await params;
  const decodedId = decodeURIComponent(pathId).trim();
  if (!decodedId) return { response: privateJson({ success: false, error: "Patient history unavailable" }, 404) };
  if (auth.user.role === "patient" && decodedId !== auth.user.userId) {
    return { response: privateJson({ success: false, error: "Forbidden" }, 403) };
  }
  return { patientId: auth.user.role === "patient" ? auth.user.userId : decodedId, user: auth.user };
}

export async function GET(request: Request, { params }: RouteContext) {
  const identity = await resolvePatientId(request, params);
  if ("response" in identity) return identity.response;
  try {
    const db = await getPersistentDb();
    const patient = await db.collection("patients").findOne({ patientId: identity.patientId });
    if (!patient) return privateJson({ success: false, error: "Patient history unavailable" }, 404);
    if (identity.user.role === "coordinator") {
      const coordinatorScope = await resolveCoordinatorScope(identity.user, db);
      if (!isCoordinatorAuthorizedForRecord(coordinatorScope, patient)) {
        return privateJson({ success: false, error: "Forbidden" }, 403);
      }
    }

    const transfusions = await db.collection("transfusions").find({
      $or: [{ patientId: identity.patientId }, { patient_id: identity.patientId }],
    }).toArray();
    transfusions.sort((a: any, b: any) => {
      const aTime = Date.parse(a.date || "") || 0;
      const bTime = Date.parse(b.date || "") || 0;
      return bTime - aTime;
    });

    const records = transfusions.map(safeRecord);
    const hemoglobinHistory = Array.isArray(patient.hemoglobinHistory)
      ? patient.hemoglobinHistory.map(safeHemoglobinMeasurement)
      : [];
    return privateJson({ success: true, records, hemoglobinHistory });
  } catch (error) {
    if (error instanceof DatabasePersistenceUnavailableError) {
      return privateJson({ success: false, error: "Patient history is temporarily unavailable" }, 503);
    }
    return privateJson({ success: false, error: "Patient history is temporarily unavailable" }, 500);
  }
}

export async function POST(request: Request, { params }: RouteContext) {
  const auth = await authorizeRequest(request, ["coordinator"]);
  if (auth.errorResponse) return privateJson({ success: false, error: "Authentication or coordinator authorization required" }, auth.errorResponse.status);

  try {
    const { patientId: pathId } = await params;
    const patientId = decodeURIComponent(pathId).trim();
    if (!patientId) return privateJson({ success: false, error: "Patient ID is required" }, 400);
    let input: TransfusionInput;
    try {
      input = await request.json();
    } catch {
      return privateJson({ success: false, error: "Invalid request body" }, 400);
    }
    if (!input || typeof input !== "object" || Array.isArray(input) || !validDate(input.date)) {
      return privateJson({ success: false, error: "A valid transfusion date is required" }, 400);
    }
    const units = optionalNumber(input.units);
    const hemoglobinBefore = optionalNumber(input.hemoglobinBefore);
    const hemoglobinAfter = optionalNumber(input.hemoglobinAfter);
    const invalidOptionalNumber = (value: unknown, parsed: number | null | undefined) => value !== undefined && parsed === undefined;
    if (invalidOptionalNumber(input.units, units) || (units != null && (!Number.isInteger(units) || units < 1)) || invalidOptionalNumber(input.hemoglobinBefore, hemoglobinBefore) || invalidOptionalNumber(input.hemoglobinAfter, hemoglobinAfter) || (input.reaction !== undefined && input.reaction !== null && typeof input.reaction !== "boolean")) {
      return privateJson({ success: false, error: "Clinical history fields have invalid types or values" }, 400);
    }
    const db = await getPersistentDb();
    const patient = await db.collection("patients").findOne({ patientId });
    if (!patient) return privateJson({ success: false, error: "Patient history unavailable" }, 404);
    const coordinatorScope = await resolveCoordinatorScope(auth.user, db);
    if (!isCoordinatorAuthorizedForRecord(coordinatorScope, patient)) {
      return privateJson({ success: false, error: "Forbidden" }, 403);
    }

    const recordedAt = new Date().toISOString();
    const record = {
      transfusionId: `TX-${crypto.randomUUID()}`,
      category: "transfusion",
      patientId,
      date: new Date(input.date).toISOString(),
      units: units ?? null,
      hemoglobinBefore: hemoglobinBefore ?? null,
      hemoglobinAfter: hemoglobinAfter ?? null,
      donorId: typeof input.donorId === "string" && input.donorId.trim() ? input.donorId.trim() : null,
      reaction: input.reaction ?? null,
      center: typeof input.center === "string" && input.center.trim() ? input.center.trim() : typeof input.hospitalName === "string" && input.hospitalName.trim() ? input.hospitalName.trim() : null,
      outcome: typeof input.outcome === "string" && input.outcome.trim() ? input.outcome.trim() : null,
      recordedAt,
      recordedBy: auth.user.userId,
      source: "coordinator_entered",
      verified: false,
    };
    const result = await db.collection("transfusions").insertOne(record);
    if (result?.acknowledged === false) throw new DatabasePersistenceUnavailableError();
    return privateJson({ success: true, record: safeRecord(record) }, 201);
  } catch (error) {
    if (error instanceof DatabasePersistenceUnavailableError) {
      return privateJson({ success: false, error: "Patient history could not be saved" }, 503);
    }
    return privateJson({ success: false, error: "Patient history could not be saved" }, 500);
  }
}
