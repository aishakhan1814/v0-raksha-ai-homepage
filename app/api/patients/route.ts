import { connectToDatabase } from "../../../lib/mongodb.ts";
import { authorizeRequest } from "../../../lib/auth.ts";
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
    const requestedPatientId = url.searchParams.get("patientId");

    let query: any = {};

    if (auth.user.role === "patient") {
      // SEC-04 Strict Patient Isolation:
      // A patient may strictly access ONLY their own record.
      // If a patient attempts to access another patient's ID via query param, reject with 403.
      if (requestedPatientId && requestedPatientId !== auth.user.userId) {
        return Response.json(
          { success: false, error: "Access denied. Patients may only access their own medical records." },
          { status: 403 }
        );
      }

      query = {
        $or: [
          { patientId: auth.user.userId },
          ...(auth.user.email ? [{ email: auth.user.email }] : []),
          ...(auth.user.phone ? [{ phone: auth.user.phone }] : [])
        ]
      };
    } else {
      // Coordinator: authorized to view registry for clinical bridge coordination
      if (requestedPatientId) {
        query = { patientId: requestedPatientId };
      }
    }

    const patients = await db.collection("patients").find(query).toArray();
    
    // Remove MongoDB _id, password hashes, and sensitive internal fields
    const cleanPatients = patients.map(({ _id, passwordHash, password, ...rest }: WithId<Document>) => rest);
    
    return Response.json(cleanPatients);
  } catch (err: any) {
    console.error("API patients fetch failed:", err);
    return Response.json({ success: false, error: err.message }, { status: 500 });
  }
}


