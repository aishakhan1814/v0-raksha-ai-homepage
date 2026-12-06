import { getPersistentDb } from "../../../../lib/mongodb.ts";
import { verifyAuth } from "../../../../lib/auth.ts";
import { createAndSendVerification, normalizeEmail } from "../../../../lib/email/verification.ts";

export async function POST(request: Request) {
  try {
    let body: any = {};
    try {
      body = await request.json();
    } catch {
      return Response.json({ success: false, error: "Invalid JSON payload" }, { status: 400 });
    }

    let email = typeof body?.email === "string" ? normalizeEmail(body.email) : "";
    const auth = await verifyAuth(request);
    if (auth.authenticated && auth.user?.email) {
      const authEmail = normalizeEmail(auth.user.email);
      if (email && email !== authEmail) {
        return Response.json(
          { success: false, error: "Forbidden: you may only resend verification for your own account email." },
          { status: 403 }
        );
      }
      if (!email) {
        email = authEmail;
      }
    }

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return Response.json({ success: false, error: "A valid email is required." }, { status: 400 });
    }

    const db = await getPersistentDb();
    let userRecord = await db.collection("patients").findOne({ email });
    let role: "patient" | "donor" = "patient";
    let userId = userRecord?.patientId;

    if (!userRecord) {
      userRecord = await db.collection("donors").findOne({ email });
      role = "donor";
      userId = userRecord?.donorId;
    }

    if (!userRecord || !userId) {
      return Response.json({ success: false, error: "Account not found for this email." }, { status: 404 });
    }

    if (userRecord.emailVerified === true) {
      return Response.json({
        success: true,
        alreadyVerified: true,
        emailVerified: true,
        email,
      });
    }

    const name = `${userRecord.firstName || ""} ${userRecord.lastName || ""}`.trim();
    const verification = await createAndSendVerification(db, {
      email,
      userId,
      role,
      name,
    });

    return Response.json({
      success: true,
      sent: verification.sent,
      emailVerified: false,
      email,
      expiresAt: verification.expiresAt,
      ...(verification.devCode ? { devCode: verification.devCode } : {}),
    });
  } catch (error: any) {
    const isDbError = error?.name === "DatabasePersistenceUnavailableError";
    return Response.json(
      {
        success: false,
        error: isDbError
          ? "Persistent database unavailable; verification code could not be issued."
          : "Internal Server Error",
      },
      { status: isDbError ? 503 : 500 }
    );
  }
}
