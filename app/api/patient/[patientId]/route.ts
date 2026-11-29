import { connectToDatabase } from "../../../../lib/mongodb.ts";
import { authorizeRequest } from "../../../../lib/auth.ts";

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

    const { _id, ...cleanPatient } = patient;
    return Response.json({ success: true, patient: cleanPatient }, { headers: privateHeaders });
  } catch (err: any) {
    return Response.json({ success: false, error: "Patient profile unavailable" }, { status: 500, headers: privateHeaders });
  }
}
