import { connectToDatabase } from "../../../../../lib/mongodb.ts";
import { authorizeRequest } from "../../../../../lib/auth.ts";
import { isCoordinatorAuthorizedForRecord, resolveCoordinatorScope, sanitizePatientRecord } from "../../../../../lib/authorization/ownership.ts";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ email: string }> }
) {
  const auth = await authorizeRequest(req, ["patient", "coordinator"]);
  if (auth.errorResponse) return auth.errorResponse;
  try {
    const { email } = await params;
    const decodedEmail = decodeURIComponent(email).trim();
    if (auth.user.role === "patient") {
      if (!auth.user.email || decodedEmail.toLowerCase() !== auth.user.email.toLowerCase()) {
        return Response.json({ success: false, error: "Forbidden" }, { status: 403 });
      }
    }
    const { db } = await connectToDatabase();

    // Find patient by email (case-insensitive)
    const patient = auth.user.role === "patient"
      ? await db.collection("patients").findOne({ patientId: auth.user.userId })
      : await db.collection("patients").findOne({ email: { $regex: new RegExp("^" + decodedEmail.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "i") } });

    if (!patient) {
      return Response.json({ success: false, error: "Patient not found" }, { status: 404 });
    }
    if (auth.user.role === "coordinator") {
      const coordinatorScope = await resolveCoordinatorScope(auth.user, db);
      if (!isCoordinatorAuthorizedForRecord(coordinatorScope, patient)) {
        return Response.json({ success: false, error: "Forbidden" }, { status: 403 });
      }
    }

    return Response.json({ success: true, patient: sanitizePatientRecord(patient) });
  } catch (err: any) {
    console.error("API patient by email fetch failed:", err);
    return Response.json({ success: false, error: "Unable to load patient profile" }, { status: 500 });
  }
}
