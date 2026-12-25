import { getDb } from "../../../../lib/mongodb.ts";

export async function GET() {
  try {
    const db = await getDb();
    const aggregate = await db.collection("donors").aggregate([
      {
        $match: {
          isDemo: { $ne: true },
          isSynthetic: { $ne: true },
        },
      },
      {
        $group: {
          _id: "$bloodType",
          count: { $sum: 1 }
        }
      },
      {
        $project: {
          bloodType: "$_id",
          count: 1,
          _id: 0
        }
      }
    ]).toArray();

    return Response.json({ success: true, bloodgroups: aggregate });
  } catch (err: any) {
    return Response.json(
      { success: false, error: err.message || "Failed to aggregate blood groups" },
      { status: 500 }
    );
  }
}
