import { authorizeRequest } from "../../../../lib/auth.ts";
import { getDb } from "../../../../lib/mongodb.ts";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ donorId: string }> }
) {
  // 1. Authorize donor or coordinator
  const auth = await authorizeRequest(req, ["donor", "coordinator"]);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  try {
    const { donorId } = await params;

    // A donor may only query their own donorId
    if (auth.user.role === "donor" && auth.user.userId !== donorId) {
      return Response.json(
        { success: false, error: "Forbidden: You may only view your own donor profile" },
        { status: 403 }
      );
    }

    const db = await getDb();

    // Fetch Donor Record from MongoDB
    const donor = await db.collection("donors").findOne({
      $or: [
        { donorId: donorId },
        { donor_id: donorId },
        { id: donorId }
      ]
    });

    if (!donor) {
      return Response.json({ success: false, error: "Donor not found" }, { status: 404 });
    }

    // Remove sensitive fields
    const { _id, password, passwordHash, ...donorData } = donor;

    // Fetch Donor's Transfusion History from MongoDB
    let transfusions: any[] = [];
    try {
      const dbTransfusions = await db.collection("transfusions").find({
        $or: [
          { donorId: donorId },
          { donor_id: donorId }
        ]
      }).toArray();
      
      transfusions = dbTransfusions.map((record: any) => ({
        transfusionId: typeof record.transfusionId === "string" ? record.transfusionId : null,
        date: typeof record.date === "string" ? record.date : null,
        units: typeof record.units === "number" ? record.units : null,
        outcome: typeof record.outcome === "string" ? record.outcome : null,
        center: typeof record.center === "string" ? record.center : typeof record.hospitalName === "string" ? record.hospitalName : null,
        recordedAt: typeof record.recordedAt === "string" ? record.recordedAt : typeof record.createdAt === "string" ? record.createdAt : null,
      }));
      transfusions.sort((a: any, b: any) => new Date(b.date || b.createdAt || 0).getTime() - new Date(a.date || a.createdAt || 0).getTime());
    } catch (e) {
      transfusions = [];
    }

    const totalDonations = donor.donationCount || donor.totalDonations || transfusions.length || 0;
    const streakMonths = totalDonations === 0
      ? 0
      : donor.streakMonths ?? (totalDonations > 12 ? 12 : totalDonations > 8 ? 8 : 4);

    return Response.json({
      success: true,
      donor: {
        ...donorData,
        totalDonations,
        streakMonths
      },
      transfusions 
    });
  } catch (err: any) {
    return Response.json({ success: false, error: err.message }, { status: 500 });
  }
}

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ donorId: string }> }
) {
  const auth = await authorizeRequest(req, ["donor", "coordinator"]);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  try {
    const { donorId } = await params;

    if (auth.user.role === "donor" && auth.user.userId !== donorId) {
      return Response.json(
        { success: false, error: "Forbidden: You may only update your own donor profile" },
        { status: 403 }
      );
    }

    const body = await req.json();
    const db = await getDb();

    // Exclude read-only and sensitive properties
    const { _id, id, donorId: dId, donor_id, password, passwordHash, ...updateFields } = body;

    const result = await db.collection("donors").updateOne(
      {
        $or: [
          { donorId: donorId },
          { donor_id: donorId }
        ]
      },
      { $set: updateFields }
    );

    if (result.matchedCount === 0) {
      return Response.json({ success: false, error: "Donor not found" }, { status: 404 });
    }

    return Response.json({ success: true, message: "Donor updated successfully" });
  } catch (err: any) {
    return Response.json({ success: false, error: err.message }, { status: 500 });
  }
}
