import { getPersistentDb } from "../../../../lib/mongodb.ts";
import { verifyPassword, signJWT, JWT_SECRET, clearAuthCookie, setAuthCookie, getSessionCookieToken, revokeSessionToken } from "../../../../lib/auth.ts";

export async function POST(request: Request) {
  if (!await revokeSessionToken(getSessionCookieToken(request))) {
    return clearAuthCookie(Response.json({ success: false, error: "Previous session could not be invalidated" }, { status: 503 }));
  }
  try {
    const body = await request.json();
    const { phone, password } = body || {};

    if (!phone || typeof phone !== "string" || !password || typeof password !== "string") {
      return clearAuthCookie(Response.json(
        { success: false, error: "Phone number and password are required" },
        { status: 400 }
      ));
    }

    const trimmedPhone = phone.trim();
    const db = await getPersistentDb();
    
    // Find donor by phone number
    const donor = await db.collection("donors").findOne({
      $or: [
        { phone: trimmedPhone },
        { phone: trimmedPhone.replace(/\s+/g, "") },
        { phone: trimmedPhone.startsWith("+91") ? trimmedPhone.substring(3) : `+91${trimmedPhone}` }
      ]
    });

    if (!donor) {
      return clearAuthCookie(Response.json(
        { success: false, error: "Authentication failed. User not found." },
        { status: 401 }
      ));
    }

    // Secure password verification (Bcrypt or Scrypt hash, constant-time)
    // Strictly NO master passwords, NO default bypasses, NO phone number passwords.
    const storedHash = donor.passwordHash || donor.password;
    const isValid = await verifyPassword(password, storedHash);

    if (!isValid) {
      return clearAuthCookie(Response.json(
        { success: false, error: "Invalid credentials" },
        { status: 401 }
      ));
    }

    const isDemoAccount = Boolean(donor?.isDemo);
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

    const resolvedOrganizationId =
      typeof donor?.organizationId === "string" && donor.organizationId.trim()
        ? donor.organizationId.trim()
        : typeof donor?.orgId === "string" && donor.orgId.trim()
          ? donor.orgId.trim()
          : undefined;
    const resolvedSiteId =
      typeof donor?.siteId === "string" && donor.siteId.trim()
        ? donor.siteId.trim()
        : undefined;

    const isSyntheticAccount = Boolean(donor?.isSynthetic);

    // Generate JWT token with verified claims and persisted scope
    const token = signJWT(
      {
        userId: donor.donorId || donor._id.toString(),
        email: donor.email || "",
        phone: donor.phone || trimmedPhone,
        role: "donor",
        name: `${donor.firstName || ""} ${donor.lastName || ""}`.trim(),
        ...(resolvedOrganizationId ? { organizationId: resolvedOrganizationId, orgId: resolvedOrganizationId } : {}),
        ...(resolvedSiteId ? { siteId: resolvedSiteId } : {}),
        ...(isDemoAccount ? { isDemo: true } : {}),
        ...(isSyntheticAccount ? { isSynthetic: true } : {}),
      },
      JWT_SECRET,
      7 * 24 * 3600 // 7 days
    );

    const fullName = `${donor.firstName || ""} ${donor.lastName || ""}`.trim() || donor.name || "Donor";
    const response = Response.json({
      success: true,
      donorId: donor.donorId || donor._id.toString(),
      ...(isDemoAccount ? { isDemo: true } : {}),
      ...(isSyntheticAccount ? { isSynthetic: true } : {}),
      user: {
        userId: donor.donorId || donor._id.toString(),
        name: fullName,
        email: donor.email,
        phone: donor.phone,
        role: "donor",
        bloodType: donor.bloodType || donor.bloodGroup || donor.blood_group,
        ...(resolvedOrganizationId ? { organizationId: resolvedOrganizationId, orgId: resolvedOrganizationId } : {}),
        ...(resolvedSiteId ? { siteId: resolvedSiteId } : {}),
        ...(isDemoAccount ? { isDemo: true } : {}),
        ...(isSyntheticAccount ? { isSynthetic: true } : {}),
      },
      donor: {
        donorId: donor.donorId || donor._id.toString(),
        name: fullName,
        firstName: donor.firstName,
        lastName: donor.lastName,
        email: donor.email,
        phone: donor.phone,
        bloodType: donor.bloodType || donor.bloodGroup || donor.blood_group
      }
    });

    return setAuthCookie(response, token);

  } catch (err: any) {
    const isDbError =
      err?.name === "DatabasePersistenceUnavailableError" ||
      err?.name === "DatabaseConfigurationError" ||
      (err instanceof Error && err.name === "DatabasePersistenceUnavailableError");
    const devDbMessage =
      err?.name === "DatabaseConfigurationError"
        ? err.message
        : "Database unavailable: could not connect to MongoDB. Ensure MongoDB is running on 127.0.0.1:27017 or check MONGODB_URI in .env.local.";
    const errorMessage = isDbError
      ? (process.env.NODE_ENV === "production" ? err.message : devDbMessage)
      : "Login failed";
    return clearAuthCookie(Response.json(
      { success: false, error: errorMessage },
      { status: isDbError ? 503 : 500 }
    ));
  }
}

