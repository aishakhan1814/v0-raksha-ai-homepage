import { getDb } from "../../../../lib/mongodb.ts";

export async function GET() {
  try {
    const db = await getDb();
    const count = await db.collection("blood_requests").countDocuments({
      status: "completed",
      isDemo: { $ne: true },
      isSynthetic: { $ne: true },
    });
    return Response.json({ success: true, count });
  } catch (err: any) {
    return Response.json(
      { success: false, error: err.message || "Failed to count requests" },
      { status: 500 }
    );
  }
}
