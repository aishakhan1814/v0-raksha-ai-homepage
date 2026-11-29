import { NextRequest, NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import { authorizeRequest } from "../../../../../lib/auth.ts";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ email: string }> }
) {
  const auth = await authorizeRequest(req, ["patient", "coordinator"]);
  if (auth.errorResponse) return auth.errorResponse;
  try {
    const { email } = await params;
    const decodedEmail = decodeURIComponent(email).trim();
    if (auth.user.role === "patient" && decodedEmail.toLowerCase() !== auth.user.email.toLowerCase()) {
      return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 });
    }
    const { db } = await connectToDatabase();
    
    // Find patient by email (case-insensitive)
    const patient = auth.user.role === "patient"
      ? await db.collection("patients").findOne({ patientId: auth.user.userId })
      : await db.collection("patients").findOne({ email: { $regex: new RegExp("^" + decodedEmail.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "i") } });
    
    if (!patient) {
      return NextResponse.json({ success: false, error: "Patient not found" }, { status: 404 });
    }
    
    const { _id, passwordHash, password, ...cleanPatient } = patient;
    return NextResponse.json({ success: true, patient: cleanPatient });
  } catch (err: any) {
    console.error("API patient by email fetch failed:", err);
    return NextResponse.json({ success: false, error: "Unable to load patient profile" }, { status: 500 });
  }
}
