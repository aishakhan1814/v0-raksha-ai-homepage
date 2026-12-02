import { getPersistentDb } from "../../../../lib/mongodb.ts";
import { verifyPassword, hashPassword, signJWT, JWT_SECRET, clearAuthCookie, setAuthCookie, getSessionCookieToken, revokeSessionToken } from "../../../../lib/auth.ts";
import crypto from "crypto";

export async function POST(request: Request) {
  if (!await revokeSessionToken(getSessionCookieToken(request))) {
    return clearAuthCookie(Response.json({ success: false, error: "Previous session could not be invalidated" }, { status: 503 }));
  }
  try {
    const body = await request.json();
    const { email, password, accountType } = body || {};

    if (!email || typeof email !== "string" || !password || typeof password !== "string") {
      return clearAuthCookie(Response.json(
        { success: false, error: "Email and password are required" },
        { status: 400 }
      ));
    }

    if (password.length < 6) {
      return clearAuthCookie(Response.json(
        { success: false, error: "Password must be at least 6 characters" },
        { status: 400 }
      ));
    }

    // Determine role: emails ending in @raksha.ai or accountType coordinator
    const emailTrim = email.trim().toLowerCase();
    let role = accountType || "donor";
    if (emailTrim === "admin@raksha.ai" || accountType === "coordinator") {
      role = "coordinator";
    } else if (emailTrim.endsWith("@raksha.ai")) {
      if (accountType !== "donor" && accountType !== "patient") {
        role = "coordinator";
      }
    }
    if (!(["patient", "donor", "coordinator"].includes(role))) {
      return clearAuthCookie(Response.json({ success: false, error: "Unsupported account role" }, { status: 400 }));
    }

    const db = await getPersistentDb();
    let userRecord: any = null;
    let userId = "";
    let userName = "";

    if (role === "coordinator") {
      // 1. Check coordinators collection in database
      userRecord = await db.collection("coordinators").findOne({ email: emailTrim });

      // 2. Fallback to environment-configured coordinator credential if collection record not yet seeded
      const envCoordPassword = process.env.COORDINATOR_PASSWORD || process.env.ADMIN_PASSWORD;
      let isEnvMatch = false;
      if (!userRecord && envCoordPassword) {
        try {
          const expectedBuf = Buffer.from(envCoordPassword);
          const inputBuf = Buffer.from(password);
          if (expectedBuf.length === inputBuf.length && crypto.timingSafeEqual(expectedBuf, inputBuf)) {
            isEnvMatch = true;
          }
        } catch {
          isEnvMatch = false;
        }
      }

      if (!userRecord && isEnvMatch) {
        // Seed coordinator account with secure hash
        const passwordHash = await hashPassword(password);
        userName = emailTrim.split("@")[0].toUpperCase();
        userId = "COORD-" + userName;
        userRecord = {
          coordinatorId: userId,
          email: emailTrim,
          name: userName,
          role: "coordinator",
          passwordHash,
          createdAt: new Date().toISOString()
        };
        await db.collection("coordinators").insertOne(userRecord);
      }

      if (!userRecord) {
        return clearAuthCookie(Response.json(
          { success: false, error: "Invalid coordinator credentials" },
          { status: 401 }
        ));
      }

      // Strictly verify coordinator password (NO BYPASS!)
      let isValidCoordinator = false;
      if (userRecord.passwordHash) {
        isValidCoordinator = await verifyPassword(password, userRecord.passwordHash);
      } else if (isEnvMatch) {
        isValidCoordinator = true;
      }

      if (!isValidCoordinator) {
        return clearAuthCookie(Response.json(
          { success: false, error: "Invalid coordinator credentials" },
          { status: 401 }
        ));
      }

      userName = userRecord.name || emailTrim.split("@")[0].toUpperCase();
      userId = userRecord.coordinatorId || "COORD-" + userName;

    } else if (role === "patient") {
      // Search in patients
      userRecord = await db.collection("patients").findOne({ email: emailTrim });
      if (userRecord) {
        userId = userRecord.patientId || userRecord._id.toString();
        userName = `${userRecord.firstName || ""} ${userRecord.lastName || ""}`.trim() || "Patient";
      }
    } else {
      // Search in donors
      userRecord = await db.collection("donors").findOne({ email: emailTrim });
      if (userRecord) {
        userId = userRecord.donorId || userRecord._id.toString();
        userName = `${userRecord.firstName || ""} ${userRecord.lastName || ""}`.trim() || "Donor";
      }
    }

    // Verify password for donors and patients
    if (role !== "coordinator") {
      if (!userRecord) {
        return clearAuthCookie(Response.json(
          { success: false, error: "Account not found" },
          { status: 401 }
        ));
      }

      // Secure password verification (Bcrypt or Scrypt hash, constant-time)
      // Strictly NO master passwords, NO default bypasses, NO phone number passwords.
      const storedHash = userRecord.passwordHash || userRecord.password;
      const isValid = await verifyPassword(password, storedHash);

      if (!isValid) {
        return clearAuthCookie(Response.json(
          { success: false, error: "Invalid password" },
          { status: 401 }
        ));
      }
    }

    // Generate JWT token with verified role and identity claims
    const token = signJWT(
      {
        userId: userId || emailTrim,
        email: emailTrim,
        phone: userRecord?.phone || "",
        role: role,
        name: userName || emailTrim.split("@")[0].toUpperCase()
      },
      JWT_SECRET,
      7 * 24 * 3600 // 7 days
    );

    const emailVerified = role === "coordinator" ? true : Boolean(userRecord?.emailVerified);

    const response = Response.json({
      success: true,
      email: emailTrim,
      role: role,
      name: userName || emailTrim.split("@")[0].toUpperCase(),
      userId: userId,
      emailVerified,
      user: { id: userId, userId, email: emailTrim, role, name: userName || emailTrim.split("@")[0].toUpperCase(), emailVerified }
    });

    return setAuthCookie(response, token);

  } catch (error: any) {
    console.error("Signin failed because account storage was unavailable or the request could not be completed.");
    return clearAuthCookie(Response.json(
      { success: false, error: error.name === "DatabasePersistenceUnavailableError" ? error.message : "Internal Server Error" },
      { status: error.name === "DatabasePersistenceUnavailableError" ? 503 : 500 }
    ));
  }
}
