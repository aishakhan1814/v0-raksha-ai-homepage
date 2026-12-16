import { getPersistentDb } from "../../../../lib/mongodb.ts";
import { hashPassword } from "../../../../lib/auth.ts";
import { createAndSendVerification } from "../../../../lib/email/verification.ts";

const CITY_COORDS: Record<string, { lat: number; lon: number }> = {
  hyderabad: { lat: 17.385, lon: 78.4867 },
  secunderabad: { lat: 17.4399, lon: 78.4983 },
  warangal: { lat: 17.9784, lon: 79.5941 },
  mumbai: { lat: 19.076, lon: 72.8777 },
  pune: { lat: 18.5204, lon: 73.8567 },
  bangalore: { lat: 12.9716, lon: 77.5946 },
  bengaluru: { lat: 12.9716, lon: 77.5946 },
  chennai: { lat: 13.0827, lon: 80.2707 },
  delhi: { lat: 28.7041, lon: 77.1025 },
  kolkata: { lat: 22.5726, lon: 88.3639 },
  ahmedabad: { lat: 23.0225, lon: 72.5714 },
  jaipur: { lat: 26.9124, lon: 75.7873 },
  lucknow: { lat: 26.8467, lon: 80.9462 },
  nagpur: { lat: 21.1458, lon: 79.0882 },
  visakhapatnam: { lat: 17.6868, lon: 83.2185 },
  vijayawada: { lat: 16.5062, lon: 80.648 },
  karimnagar: { lat: 18.4386, lon: 79.1288 },
  nizamabad: { lat: 18.6725, lon: 78.0941 },
};

const BLOOD_GROUP_FULL_NAMES: Record<string, string> = {
  "A+": "A Positive",
  "A-": "A Negative",
  "B+": "B Positive",
  "B-": "B Negative",
  "AB+": "AB Positive",
  "AB-": "AB Negative",
  "O+": "O Positive",
  "O-": "O Negative",
};

const VALID_DONATION_HISTORY_TYPES = new Set(["FIRST_TIME", "PREVIOUS_DONOR"]);

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const {
      firstName,
      lastName,
      phone,
      email,
      password,
      age,
      gender,
      bloodType,
      state,
      city,
      donationHistoryType,
      lastDonated,
      donationCount,
      weight,
      hasConditions,
      conditions,
      availability,
      preferredTime,
      maxDistance,
      consentShare,
      consentNotify,
      consentData,
      consentAge,
    } = body;

    // Validate required fields
    if (!firstName || !lastName || !phone || !bloodType || !city) {
      return Response.json(
        { success: false, error: "Missing required fields (Name, Phone, Blood Type, City)" },
        { status: 400 }
      );
    }
    if (typeof password !== "string" || password.trim().length < 8) {
      return Response.json({ success: false, error: "A password of at least 8 characters is required" }, { status: 400 });
    }

    const normalizedBloodType = typeof bloodType === "string" ? bloodType.trim().toUpperCase() : "";
    const fullBloodGroup = BLOOD_GROUP_FULL_NAMES[normalizedBloodType];
    if (!fullBloodGroup) {
      return Response.json(
        { success: false, error: `Unsupported blood type '${bloodType}'. Must be one of: ${Object.keys(BLOOD_GROUP_FULL_NAMES).join(", ")}` },
        { status: 400 }
      );
    }

    const normalizedHasConditions =
      typeof hasConditions === "string"
        ? hasConditions.trim().toLowerCase()
        : "";
    if (normalizedHasConditions !== "yes" && normalizedHasConditions !== "no") {
      return Response.json(
        { success: false, error: "Medical conditions declaration ('yes' or 'no') is required" },
        { status: 400 }
      );
    }

    const normalizedHistoryType =
      typeof donationHistoryType === "string" ? donationHistoryType.trim().toUpperCase() : "";
    if (!VALID_DONATION_HISTORY_TYPES.has(normalizedHistoryType)) {
      return Response.json(
        { success: false, error: "Donation history type ('FIRST_TIME' or 'PREVIOUS_DONOR') is required" },
        { status: 400 }
      );
    }

    const trimmedLastDonated = typeof lastDonated === "string" ? lastDonated.trim() : "";
    let resolvedLastDonated: string | null = null;
    if (normalizedHistoryType === "FIRST_TIME") {
      if (trimmedLastDonated) {
        return Response.json(
          { success: false, error: "First-time donors must not provide a previous donation date" },
          { status: 400 }
        );
      }
      resolvedLastDonated = null;
    } else {
      const parsedLastDonated = Date.parse(trimmedLastDonated);
      if (!trimmedLastDonated || !Number.isFinite(parsedLastDonated) || parsedLastDonated > Date.now()) {
        return Response.json(
          { success: false, error: "A valid past last-donation date is required for previous donors" },
          { status: 400 }
        );
      }
      resolvedLastDonated = trimmedLastDonated;
    }

    const db = await getPersistentDb();

    const trimmedPhone = phone.trim();
    const cleanedPhone = trimmedPhone.replace(/\s+/g, "");
    const phoneVariants = Array.from(
      new Set([
        trimmedPhone,
        cleanedPhone,
        cleanedPhone.startsWith("+91") ? cleanedPhone.slice(3) : `+91${cleanedPhone}`,
      ])
    );
    const cleanEmail = typeof email === "string" ? email.trim().toLowerCase() : "";

    // Check if phone or email is already registered
    const duplicateQuery = cleanEmail
      ? { $or: [...phoneVariants.map((p) => ({ phone: p })), { email: cleanEmail }] }
      : { $or: phoneVariants.map((p) => ({ phone: p })) };
    const existingDonor = await db.collection("donors").findOne(duplicateQuery);
    if (existingDonor) {
      const isEmailMatch = Boolean(cleanEmail && existingDonor.email === cleanEmail);
      return Response.json(
        {
          success: false,
          error: isEmailMatch
            ? "Email address already registered"
            : "Phone number already registered",
        },
        { status: 409 }
      );
    }

    // Map city to coordinates
    const cityKey = city.toLowerCase().trim();
    const coords = CITY_COORDS[cityKey] || null;

    // Generate unique donorId matching RKD-[bloodType]-[rand] format
    const randCode = Math.random().toString(36).substring(2, 7).toUpperCase();
    const donorId = `RKD-${normalizedBloodType.replace(/\s+/g, "")}-${randCode}`;

    // Hash password securely (Scrypt hash, constant-time)
    // SEC-05: Strictly NO plaintext password stored in database!
    const passwordHash = await hashPassword(password.trim());

    const resolvedDonationCount =
      donationCount === undefined || donationCount === null || donationCount === "" || !Number.isFinite(Number(donationCount))
        ? null
        : Number(donationCount);

    const newDonor = {
      donorId,
      firstName,
      lastName,
      phone: trimmedPhone,
      email: cleanEmail,
      emailVerified: false,
      emailVerifiedAt: null,
      bloodType: normalizedBloodType,
      bloodGroup: normalizedBloodType,
      blood_group: fullBloodGroup,
      city,
      state: state || "",
      latitude: coords?.lat ?? null,
      longitude: coords?.lon ?? null,
      age: age === undefined || age === null || age === "" ? null : (parseInt(age) || null),
      gender: gender || null,
      donationHistoryType: normalizedHistoryType,
      donationCount: resolvedDonationCount,
      lastDonated: resolvedLastDonated,
      registrationDate: new Date().toISOString().split("T")[0],
      lastContacted: null,
      hasConditions: normalizedHasConditions,
      conditions: conditions || null,
      availability: Array.isArray(availability) ? availability : null,
      feedbackScore: null,
      extendedAntigens: null,
      totalCalls: null,
      frequencyInDays: null,
      weight: weight === undefined || weight === null || weight === "" ? null : (parseFloat(weight) || null),
      preferredTime: preferredTime || null,
      maxDistance: maxDistance === undefined || maxDistance === null || maxDistance === "" ? null : (parseFloat(maxDistance) || null),
      donorType: null,
      aiStatus: null,
      aiConfidence: null,
      aiEvaluatedAt: null,
      isVerified: false,
      isActive: null,
      consentShare: !!consentShare,
      consentNotify: !!consentNotify,
      consentData: !!consentData,
      consentAge: !!consentAge,
      passwordHash,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await db.collection("donors").insertOne(newDonor);

    let emailVerification: { required: boolean; verified: boolean; expiresAt?: string; deferred?: boolean; devCode?: string } | undefined;
    if (cleanEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      try {
        const verification = await createAndSendVerification(db, {
          email: cleanEmail,
          userId: donorId,
          role: "donor",
          name: `${firstName} ${lastName}`.trim(),
        });
        emailVerification = {
          required: true,
          verified: false,
          expiresAt: verification.expiresAt,
          ...(verification.devCode ? { devCode: verification.devCode } : {}),
        };
      } catch {
        console.error("Donor verification email dispatch deferred after registration.");
        emailVerification = {
          required: true,
          verified: false,
          deferred: true,
        };
      }
    }

    // Return the response format expected by register/donor page
    return Response.json({
      success: true,
      donorId,
      ...(emailVerification ? { emailVerification } : {}),
      donor: {
        donorId,
        firstName,
        lastName,
        phone: trimmedPhone,
        email: cleanEmail,
        emailVerified: false,
        bloodType: normalizedBloodType,
        bloodGroup: normalizedBloodType,
        blood_group: fullBloodGroup,
        hasConditions: normalizedHasConditions,
        donationHistoryType: normalizedHistoryType,
        city,
      }
    });

  } catch (err: any) {
    console.error("Donor registration failed; persistent storage was not confirmed.");
    const isDbError = err?.name === "DatabasePersistenceUnavailableError" || err?.name === "DatabaseConfigurationError";
    const devDbMessage =
      err?.name === "DatabaseConfigurationError"
        ? err.message
        : "Database unavailable: could not connect to MongoDB. Ensure MongoDB is running on 127.0.0.1:27017 or check MONGODB_URI in .env.local.";
    const errorMessage = isDbError
      ? (process.env.NODE_ENV === "production" ? err.message : devDbMessage)
      : "Registration could not be completed";
    return Response.json(
      { success: false, error: errorMessage },
      { status: isDbError ? 503 : 500 }
    );
  }
}
