import { authorizeRequest } from "../../../lib/auth.ts";
import { getPersistentDb } from "../../../lib/mongodb.ts";

function privateJson(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store, max-age=0, must-revalidate", Pragma: "no-cache", Vary: "Cookie" } });
}

/** Donor-facing activity only. Patient clinical fields are never returned here. */
export async function GET(request: Request) {
  const auth = await authorizeRequest(request, ["donor", "coordinator"]);
  if (auth.errorResponse) return privateJson({ success: false, error: "Authentication required" }, auth.errorResponse.status);
  const requestedDonorId = new URL(request.url).searchParams.get("donorId");
  if (auth.user.role === "donor" && requestedDonorId && requestedDonorId !== auth.user.userId) {
    return privateJson({ success: false, error: "Forbidden" }, 403);
  }
  const donorId = auth.user.role === "donor" ? auth.user.userId : requestedDonorId;
  if (!donorId) return privateJson({ success: false, error: "donorId query parameter is required" }, 400);

  try {
    const db = await getPersistentDb();
    const records = await db.collection("transfusions").find({
      $or: [{ donorId }, { donor_id: donorId }],
    }).toArray();
    const donorActivity = records.map((record: any) => ({
      transfusionId: typeof record.transfusionId === "string" ? record.transfusionId : null,
      date: typeof record.date === "string" ? record.date : null,
      units: typeof record.units === "number" ? record.units : null,
      outcome: typeof record.outcome === "string" ? record.outcome : null,
      center: typeof record.center === "string" ? record.center : typeof record.hospitalName === "string" ? record.hospitalName : null,
      recordedAt: typeof record.recordedAt === "string" ? record.recordedAt : typeof record.createdAt === "string" ? record.createdAt : null,
    }));
    return privateJson({ success: true, records: donorActivity });
  } catch {
    return privateJson({ success: false, error: "Transfusion activity is temporarily unavailable" }, 503);
  }
}
