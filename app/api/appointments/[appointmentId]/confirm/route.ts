import { getDb } from "../../../../../lib/mongodb.ts";
import { authorizeRequest } from "../../../../../lib/auth.ts";

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ appointmentId: string }> }
) {
  const auth = await authorizeRequest(req, ["donor", "coordinator"]);
  if (auth.errorResponse) return auth.errorResponse;

  try {
    const { appointmentId } = await params;
    const db = await getDb();

    const filter: Record<string, string> = { appointmentId };
    if (auth.user.role === "donor") filter.donorId = auth.user.userId;
    const result = await db.collection("appointments").updateOne(
      filter,
      {
        $set: {
          donorConfirmed: true,
          status: "confirmed"
        }
      }
    );

    if (result.matchedCount === 0) {
      return Response.json(
        { success: false, error: "Appointment not found" },
        { status: 404 }
      );
    }

    return Response.json({
      success: true,
      message: "Appointment confirmed successfully"
    });

  } catch (err: any) {
    console.error("Failed to confirm appointment:", err);
    return Response.json(
      { success: false, error: "Failed to confirm appointment" },
      { status: 500 }
    );
  }
}
