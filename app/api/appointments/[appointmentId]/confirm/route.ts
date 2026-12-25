import { getDb } from "../../../../../lib/mongodb.ts";
import { authorizeRequest } from "../../../../../lib/auth.ts";
import { isCoordinatorAuthorizedForRecord, resolveCoordinatorScope } from "../../../../../lib/authorization/ownership.ts";

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ appointmentId: string }> }
) {
  const auth = await authorizeRequest(req, ["donor", "coordinator"]);
  if (auth.errorResponse) return auth.errorResponse;

  try {
    const { appointmentId } = await params;
    const decodedId = decodeURIComponent(appointmentId).trim();
    const db = await getDb();

    if (auth.user.role === "coordinator") {
      const existing = await db.collection("appointments").findOne({ appointmentId: decodedId });
      if (!existing) {
        return Response.json(
          { success: false, error: "Appointment not found" },
          { status: 404 }
        );
      }
      if (
        Boolean(existing?.isDemo) !== Boolean(auth.user.isDemo) ||
        Boolean(existing?.isSynthetic) !== Boolean(auth.user.isSynthetic)
      ) {
        return Response.json({ success: false, error: "Forbidden" }, { status: 403 });
      }
      const coordinatorScope = await resolveCoordinatorScope(auth.user, db);
      if (
        !isCoordinatorAuthorizedForRecord(
          {
            ...coordinatorScope,
            isDemo: Boolean(auth.user.isDemo),
            isSynthetic: Boolean(auth.user.isSynthetic),
          },
          existing
        )
      ) {
        return Response.json(
          { success: false, error: "Forbidden" },
          { status: 403 }
        );
      }
    }

    const filter: Record<string, any> = { appointmentId: decodedId };
    if (auth.user.role === "donor") {
      filter.$or = [{ donorId: auth.user.userId }, { donor_id: auth.user.userId }];
      const existingDonorAppt = await db.collection("appointments").findOne(filter);
      if (
        existingDonorAppt &&
        (Boolean(existingDonorAppt?.isDemo) !== Boolean(auth.user.isDemo) ||
          Boolean(existingDonorAppt?.isSynthetic) !== Boolean(auth.user.isSynthetic))
      ) {
        return Response.json({ success: false, error: "Forbidden" }, { status: 403 });
      }
    }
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
