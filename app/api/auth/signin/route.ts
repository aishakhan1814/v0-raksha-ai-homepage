import { getPersistentDb } from "../../../../lib/mongodb.ts";
import { verifyPassword, hashPassword, signJWT, JWT_SECRET, clearAuthCookie, setAuthCookie, getSessionCookieToken, revokeSessionToken } from "../../../../lib/auth.ts";
import crypto from "crypto";

export async function POST(request: Request) {
  if (!await revokeSessionToken(getSessionCookieToken(request))) {
    return clearAuthCookie(Response.json({ success: false, error: "Previous session could not be invalidated" }, { status: 503 }));
  }
  try {
    const body = await request.json();
    const { identifier, email, phone, password, accountType } = body || {};

    const rawIdentifier =
      typeof identifier === "string" && identifier.trim()
        ? identifier.trim()
        : typeof email === "string" && email.trim()
        ? email.trim()
        : typeof phone === "string" && phone.trim()
        ? phone.trim()
        : "";

    if (!rawIdentifier || !password || typeof password !== "string") {
      return clearAuthCookie(Response.json(
        { success: false, error: "Email or phone number and password are required" },
        { status: 400 }
      ));
    }

    if (password.length < 6) {
      return clearAuthCookie(Response.json(
        { success: false, error: "Password must be at least 6 characters" },
        { status: 400 }
      ));
    }

    const isEmail = rawIdentifier.includes("@");
    const emailTrim = isEmail ? rawIdentifier.toLowerCase() : "";
    const cleanedPhone = rawIdentifier.replace(/\s+/g, "");
    const phoneVariants = isEmail
      ? []
      : Array.from(
          new Set([
            rawIdentifier,
            cleanedPhone,
            cleanedPhone.startsWith("+91") ? cleanedPhone.slice(3) : `+91${cleanedPhone}`,
          ])
        );

    // Determine role strictly from explicit accountType; fall back only when accountType is omitted.
    const explicitType = typeof accountType === "string" ? accountType.trim() : "";
    let role = explicitType || "donor";
    if (!explicitType) {
      if (emailTrim === "admin@raksha.ai" || emailTrim.endsWith("@raksha.ai")) {
        role = "coordinator";
      }
    } else if (explicitType === "coordinator" || explicitType === "blood_centre" || explicitType === "lab" || explicitType === "patient" || explicitType === "donor") {
      role = explicitType;
    }
    if (!(["patient", "donor", "coordinator", "blood_centre", "lab"].includes(role))) {
      return clearAuthCookie(Response.json({ success: false, error: "Unsupported account role" }, { status: 400 }));
    }
    if ((role === "coordinator" || role === "blood_centre" || role === "lab") && !isEmail) {
      return clearAuthCookie(Response.json(
        { success: false, error: "Staff login requires an email address" },
        { status: 400 }
      ));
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

      const canonicalCoordinatorId =
        typeof userRecord.coordinatorId === "string" && userRecord.coordinatorId.trim()
          ? userRecord.coordinatorId.trim()
          : "";
      if (!canonicalCoordinatorId) {
        return clearAuthCookie(Response.json(
          { success: false, error: "Invalid coordinator account configuration" },
          { status: 401 }
        ));
      }

      userName = userRecord.name || emailTrim.split("@")[0].toUpperCase();
      userId = canonicalCoordinatorId;

    } else if (role === "blood_centre" || role === "lab") {
      // Staff roles must exist in persisted staff_users collection with matching role & passwordHash
      userRecord = await db.collection("staff_users").findOne({ email: emailTrim, role });
      if (!userRecord || userRecord.role !== role) {
        return clearAuthCookie(Response.json(
          { success: false, error: "Invalid staff credentials" },
          { status: 401 }
        ));
      }

      const isValidStaff = await verifyPassword(password, userRecord.passwordHash);
      if (!isValidStaff) {
        return clearAuthCookie(Response.json(
          { success: false, error: "Invalid staff credentials" },
          { status: 401 }
        ));
      }

      userName = userRecord.name || emailTrim.split("@")[0].toUpperCase();
      userId = userRecord.staffId || userRecord.userId || userRecord._id?.toString() || "";
      if (!userId) {
        return clearAuthCookie(Response.json(
          { success: false, error: "Invalid staff account configuration" },
          { status: 401 }
        ));
      }

    } else if (role === "patient") {
      // Search in patients by email or phone
      const lookupQuery = isEmail ? { email: emailTrim } : { $or: phoneVariants.map((p) => ({ phone: p })) };
      userRecord = await db.collection("patients").findOne(lookupQuery);
      if (userRecord) {
        userId = userRecord.patientId || userRecord._id.toString();
        userName = `${userRecord.firstName || ""} ${userRecord.lastName || ""}`.trim() || "Patient";
      }
    } else {
      // Search in donors by email or phone
      const lookupQuery = isEmail ? { email: emailTrim } : { $or: phoneVariants.map((p) => ({ phone: p })) };
      userRecord = await db.collection("donors").findOne(lookupQuery);
      if (userRecord) {
        userId = userRecord.donorId || userRecord._id.toString();
        userName = `${userRecord.firstName || ""} ${userRecord.lastName || ""}`.trim() || "Donor";
      }
    }

    // Verify password for donors and patients
    if (role === "patient" || role === "donor") {
      if (!userRecord) {
        return clearAuthCookie(Response.json(
          { success: false, error: "No account found for that email or phone number" },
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

    const resolvedEmail = (userRecord?.email || emailTrim || "").toLowerCase();
    const resolvedPhone = userRecord?.phone || (!isEmail ? rawIdentifier : "");
    const resolvedName = userName || (resolvedEmail ? resolvedEmail.split("@")[0].toUpperCase() : "USER");

    const resolvedOrganizationId =
      typeof userRecord?.organizationId === "string" && userRecord.organizationId.trim()
        ? userRecord.organizationId.trim()
        : typeof userRecord?.orgId === "string" && userRecord.orgId.trim()
          ? userRecord.orgId.trim()
          : undefined;
    const resolvedSiteId =
      typeof userRecord?.siteId === "string" && userRecord.siteId.trim()
        ? userRecord.siteId.trim()
        : undefined;

    const isDemoAccount = Boolean(userRecord?.isDemo);
    const isSyntheticAccount = Boolean(userRecord?.isSynthetic);
    if (
      isDemoAccount &&
      (process.env.NODE_ENV === "production" ||
        Boolean(process.env.VERCEL) ||
        process.env.VERCEL_ENV === "production" ||
        process.env.VERCEL_ENV === "preview" ||
        process.env.ENABLE_DEMO_MODE !== "true")
    ) {
      return clearAuthCookie(Response.json(
        { success: false, error: "Demo accounts are disabled in this environment" },
        { status: 403 }
      ));
    }

    // Generate JWT token with verified role and identity claims
    const token = signJWT(
      {
        userId: userId || resolvedEmail || resolvedPhone,
        email: resolvedEmail,
        phone: resolvedPhone,
        role: role,
        name: resolvedName,
        ...(resolvedOrganizationId ? { organizationId: resolvedOrganizationId, orgId: resolvedOrganizationId } : {}),
        ...(resolvedSiteId ? { siteId: resolvedSiteId } : {}),
        ...(isDemoAccount ? { isDemo: true } : {}),
        ...(isSyntheticAccount ? { isSynthetic: true } : {}),
      },
      JWT_SECRET,
      7 * 24 * 3600 // 7 days
    );

    const emailVerified =
      role === "coordinator" || role === "blood_centre" || role === "lab"
        ? true
        : Boolean(userRecord?.emailVerified);

    const response = Response.json({
      success: true,
      email: resolvedEmail,
      phone: resolvedPhone,
      role: role,
      name: resolvedName,
      userId: userId,
      emailVerified,
      ...(isDemoAccount ? { isDemo: true } : {}),
      ...(isSyntheticAccount ? { isSynthetic: true } : {}),
      user: {
        id: userId,
        userId,
        email: resolvedEmail,
        phone: resolvedPhone,
        role,
        name: resolvedName,
        emailVerified,
        ...(resolvedOrganizationId ? { organizationId: resolvedOrganizationId, orgId: resolvedOrganizationId } : {}),
        ...(resolvedSiteId ? { siteId: resolvedSiteId } : {}),
        ...(isDemoAccount ? { isDemo: true } : {}),
        ...(isSyntheticAccount ? { isSynthetic: true } : {}),
      },
    });

    return setAuthCookie(response, token);

  } catch (error: any) {
    console.error("Signin failed because account storage was unavailable or the request could not be completed.");
    const isDbError = error?.name === "DatabasePersistenceUnavailableError" || error?.name === "DatabaseConfigurationError";
    const devDbMessage =
      error?.name === "DatabaseConfigurationError"
        ? error.message
        : "Database unavailable: could not connect to MongoDB. Ensure MongoDB is running on 127.0.0.1:27017 or check MONGODB_URI in .env.local.";
    const errorMessage = isDbError
      ? (process.env.NODE_ENV === "production" ? error.message : devDbMessage)
      : "Internal Server Error";
    return clearAuthCookie(Response.json(
      { success: false, error: errorMessage },
      { status: isDbError ? 503 : 500 }
    ));
  }
}
