import { connectToDatabase } from "../../../lib/mongodb.ts";
import { authorizeRequest } from "../../../lib/auth.ts";
import { isCoordinatorAuthorizedForRecord, resolveCoordinatorScope, sanitizePatientRecord } from "../../../lib/authorization/ownership.ts";
import type { Document, WithId } from "mongodb";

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


