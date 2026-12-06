import { getPersistentDb } from "../../../../lib/mongodb.ts";
import { verifyAuth } from "../../../../lib/auth.ts";
import { verifyEmailCode } from "../../../../lib/email/verification.ts";

export async function POST(request: Request) {
  try {
    let body: any = {};
    try {
      body = await request.json();
    } catch {
      return Response.json({ success: false, error: "Invalid JSON payload" }, { status: 400 });
    }

    let email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const code = typeof body?.code === "string" ? body.code.trim() : "";

    const auth = await verifyAuth(request);
    if (auth.authenticated && auth.user?.email) {
      const authEmail = auth.user.email.trim().toLowerCase();
      if (email && email !== authEmail) {
        return Response.json(
          { success: false, error: "Forbidden: you may only verify your own account email." },
          { status: 403 }
        );
      }
      if (!email) {
        email = authEmail;
      }
    }

    if (!email || !code) {
      return Response.json(
        { success: false, error: "Email and verification code are required." },
        { status: 400 }
      );
    }

    const db = await getPersistentDb();
    const result = await verifyEmailCode(db, { email, code });

    if (!result.success) {
      return Response.json(
        {
          success: false,
          error: result.error,
          ...(result.attemptsRemaining !== undefined ? { attemptsRemaining: result.attemptsRemaining } : {}),
        },
        { status: result.status }
      );
    }

    return Response.json({
      success: true,
      emailVerified: true,
      email: result.email,
      userId: result.userId,
      role: result.role,
      verifiedAt: result.verifiedAt,
      ...(result.alreadyVerified ? { alreadyVerified: true } : {}),
    });
  } catch (error: any) {
    const isDbError = error?.name === "DatabasePersistenceUnavailableError";
    return Response.json(
      {
        success: false,
        error: isDbError
          ? "Persistent database unavailable; verification could not be confirmed."
          : "Internal Server Error",
      },
      { status: isDbError ? 503 : 500 }
    );
  }
}
