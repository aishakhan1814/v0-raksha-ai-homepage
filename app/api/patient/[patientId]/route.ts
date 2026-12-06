import { connectToDatabase, DatabasePersistenceUnavailableError, getPersistentDb } from "../../../../lib/mongodb.ts";
import { authorizeRequest } from "../../../../lib/auth.ts";
import { isCoordinatorAuthorizedForRecord, resolveCoordinatorScope, sanitizePatientRecord } from "../../../../lib/authorization/ownership.ts";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ patientId: string }> }
) {
  const auth = await authorizeRequest(req, ["patient", "coordinator"]);
  const privateHeaders = { "Cache-Control": "private, no-store, max-age=0, must-revalidate", Pragma: "no-cache", Vary: "Cookie" };
  if (auth.errorResponse) return Response.json({ success: false, error: auth.errorResponse.status === 403 ? "Forbidden" : "Authentication required" }, { status: auth.errorResponse.status, headers: privateHeaders });
  try {
    const { patientId } = await params;
    const decodedId = decodeURIComponent(patientId).trim();
    if (auth.user.role === "patient" && decodedId !== auth.user.userId) {
      return Response.json({ success: false, error: "Forbidden" }, { status: 403, headers: privateHeaders });
    }
    const { db } = await connectToDatabase();

    const patient = await db.collection("patients").findOne({ patientId: decodedId });

    if (!patient) {
      return Response.json({ success: false, error: "Patient not found" }, { status: 404, headers: privateHeaders });
    }

    if (Boolean(auth.user.isDemo) !== Boolean(patient?.isDemo)) {
      return Response.json({ success: false, error: "Forbidden" }, { status: 403, headers: privateHeaders });
    }

    if (auth.user.role === "coordinator") {
      const coordinatorScope = await resolveCoordinatorScope(auth.user, db);
      if (!isCoordinatorAuthorizedForRecord(coordinatorScope, patient)) {
        return Response.json({ success: false, error: "Forbidden" }, { status: 403, headers: privateHeaders });
      }
    }

    return Response.json({ success: true, patient: sanitizePatientRecord(patient) }, { headers: privateHeaders });
  } catch (err: any) {
    return Response.json({ success: false, error: "Patient profile unavailable" }, { status: 500, headers: privateHeaders });
  }
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ patientId: string }> }
) {
  const privateHeaders = { "Cache-Control": "private, no-store, max-age=0, must-revalidate", Pragma: "no-cache", Vary: "Cookie" };
  const auth = await authorizeRequest(req, ["coordinator"]);
  if (auth.errorResponse) {
    return Response.json(
      { success: false, error: auth.errorResponse.status === 403 ? "Forbidden" : "Authentication required" },
      { status: auth.errorResponse.status, headers: privateHeaders }
    );
  }

  try {
    const { patientId } = await params;
    const decodedId = decodeURIComponent(patientId).trim();
    if (!decodedId) {
      return Response.json({ success: false, error: "Patient ID is required" }, { status: 400, headers: privateHeaders });
    }

    const db = await getPersistentDb();
    const patient = await db.collection("patients").findOne({ patientId: decodedId });
    if (!patient) {
      return Response.json({ success: false, error: "Patient not found" }, { status: 404, headers: privateHeaders });
    }

    if (Boolean(auth.user.isDemo) !== Boolean(patient?.isDemo)) {
      return Response.json({ success: false, error: "Forbidden" }, { status: 403, headers: privateHeaders });
    }

    const coordinatorScope = await resolveCoordinatorScope(auth.user, db);
    if (!isCoordinatorAuthorizedForRecord(coordinatorScope, patient)) {
      return Response.json({ success: false, error: "Forbidden" }, { status: 403, headers: privateHeaders });
    }

    const result = await db.collection("patients").deleteOne({ patientId: decodedId });
    if (result?.acknowledged === false || result?.deletedCount === 0) {
      return Response.json({ success: false, error: "Patient not found" }, { status: 404, headers: privateHeaders });
    }

    return Response.json({ success: true, message: "Patient record deleted" }, { headers: privateHeaders });
  } catch (err: any) {
    if (err instanceof DatabasePersistenceUnavailableError) {
      return Response.json({ success: false, error: "Persistent storage unavailable" }, { status: 503, headers: privateHeaders });
    }
    return Response.json({ success: false, error: "Failed to delete patient record" }, { status: 500, headers: privateHeaders });
  }
}
