import { NextRequest, NextResponse } from "next/server";
import { getDb } from "../../../lib/mongodb.ts";
import { authorizeRequest } from "../../../lib/auth.ts";
import type { Document, WithId } from "mongodb";

export async function GET(req: NextRequest) {
  const auth = await authorizeRequest(req, ["patient", "donor", "coordinator"]);
  if (auth.errorResponse) return auth.errorResponse;
  try {
    const requestedId = new URL(req.url).searchParams.get("userId");
    const userId = auth.user.role === "coordinator" ? requestedId : auth.user.userId;
    if (!userId || (auth.user.role !== "coordinator" && requestedId && requestedId !== auth.user.userId)) {
      return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 });
    }
    const db = await getDb();
    const notifications = await db.collection("notifications").find({ userId }).sort({ createdAt: -1 }).toArray();
    return NextResponse.json({ success: true, notifications: notifications.map(({ _id, ...rest }: WithId<Document>) => rest) });
  } catch {
    return NextResponse.json({ success: false, error: "Failed to fetch notifications" }, { status: 500 });
  }
}
