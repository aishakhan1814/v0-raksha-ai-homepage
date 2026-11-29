import { authorizeRequest } from "../../../../lib/auth.ts";
import { getDb } from "../../../../lib/mongodb.ts";

export async function GET(req: Request) {
  // 1. Authenticate donor or coordinator
  const auth = await authorizeRequest(req, ["donor", "coordinator"]);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  try {
    const url = new URL(req.url);
    const requestedDonorId = url.searchParams.get("donorId");

    // Donors can only access their own profile; coordinators may inspect any donor
    const targetId = (auth.user.role === "coordinator" && requestedDonorId)
      ? requestedDonorId
      : auth.user.userId;

    const db = await getDb();
    
    // Find donor by ID, email, or phone matching verified identity
    const query: any = {
      $or: [
        { donorId: targetId },
        { donor_id: targetId },
        { id: targetId }
      ]
    };

    if (auth.user.role === "donor") {
      if (auth.user.email) query.$or.push({ email: auth.user.email });
      if (auth.user.phone) query.$or.push({ phone: auth.user.phone });
    }

    const donor = await db.collection("donors").findOne(query);

    if (!donor) {
      // If donor record is not yet in DB, check if user session has identity
      return Response.json(
        { success: false, error: "Donor profile not found" },
        { status: 404 }
      );
    }

    // Strip sensitive fields
    const { _id, password, passwordHash, ...sanitizedDonor } = donor;

    // Fetch actual transfusion history
    const records = await db.collection("transfusions").find({
        $or: [
          { donorId: targetId },
          { donor_id: targetId },
          { donorId: donor.donorId }
        ]
      }).toArray();
    const transfusions = records.map((record: any) => ({
      transfusionId: typeof record.transfusionId === "string" ? record.transfusionId : null,
      date: typeof record.date === "string" ? record.date : null,
      units: typeof record.units === "number" ? record.units : null,
      outcome: typeof record.outcome === "string" ? record.outcome : null,
      center: typeof record.center === "string" ? record.center : typeof record.hospitalName === "string" ? record.hospitalName : null,
      recordedAt: typeof record.recordedAt === "string" ? record.recordedAt : typeof record.createdAt === "string" ? record.createdAt : null,
    }));

    // Honest formatting
    const totalDonations = donor.donationCount ?? donor.totalDonations ?? (transfusions.length ? transfusions.length : null);
    const streakMonths = donor.streakMonths ?? null;

    const profileData = {
      ...sanitizedDonor,
      name: donor.name || `${donor.firstName || ""} ${donor.lastName || ""}`.trim() || auth.user.name,
      bloodGroup: donor.bloodType || donor.bloodGroup || "",
      city: donor.city || "",
      totalDonations,
      streakMonths,
      registrationDate: donor.registrationDate || donor.createdAt || null,
      isEligible: donor.isEligible !== undefined ? donor.isEligible : null // Do not falsely presume eligibility
    };

    return Response.json({
      success: true,
      donor: profileData,
      transfusions
    });

  } catch (err: any) {
    console.error("Failed to fetch donor profile:", err);
    return Response.json(
      { success: false, error: "Failed to retrieve donor profile" },
      { status: 500 }
    );
  }
}
