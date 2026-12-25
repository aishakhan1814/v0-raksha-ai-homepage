import { authorizeRequest } from "../../../../lib/auth.ts";
import { extractScope, isCoordinatorAuthorizedForRecord, resolveCoordinatorScope } from "../../../../lib/authorization/ownership.ts";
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

    if (Boolean(donor?.isDemo) !== Boolean(auth.user.isDemo)) {
      return Response.json(
        { success: false, error: "Forbidden: demo/production boundary mismatch" },
        { status: 403 }
      );
    }
    if (Boolean(donor?.isSynthetic) !== Boolean(auth.user.isSynthetic)) {
      return Response.json(
        { success: false, error: "Forbidden: synthetic/clinical boundary mismatch" },
        { status: 403 }
      );
    }

    if (auth.user.role === "coordinator") {
      const coordinatorScope = await resolveCoordinatorScope(auth.user, db);
      const donorScope = extractScope(donor);
      if (
        (coordinatorScope.orgId || coordinatorScope.siteId || donorScope.orgId || donorScope.siteId || donor?.isDemo || donor?.isSynthetic) &&
        !isCoordinatorAuthorizedForRecord(
          {
            ...coordinatorScope,
            isDemo: Boolean(auth.user.isDemo),
            isSynthetic: Boolean(auth.user.isSynthetic),
          },
          donor
        )
      ) {
        return Response.json(
          { success: false, error: "Forbidden: donor outside coordinator scope" },
          { status: 403 }
        );
      }
    }

    // Strip sensitive fields
    const { _id, password, passwordHash, ...sanitizedDonor } = donor;

    // Fetch actual transfusion history (filtered to donor's demo boundary)
    const rawRecords = await db.collection("transfusions").find({
        $or: [
          { donorId: targetId },
          { donor_id: targetId },
          { donorId: donor.donorId }
        ]
      }).toArray();
    const records = rawRecords.filter((rec: any) => Boolean(rec?.isDemo) === Boolean(donor?.isDemo));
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
