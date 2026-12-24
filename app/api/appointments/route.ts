import { getDb } from "../../../lib/mongodb.ts";
import { authorizeRequest } from "../../../lib/auth.ts";
import { isCoordinatorAuthorizedForRecord, resolveCoordinatorScope } from "../../../lib/authorization/ownership.ts";
import type { Document, WithId } from "mongodb";

export async function GET(req: Request) {
  const auth = await authorizeRequest(req, ["patient", "donor", "coordinator"]);
  if (auth.errorResponse) return auth.errorResponse;

  try {
    const { searchParams } = new URL(req.url);
    const requestedDonorId = searchParams.get("donorId");
    const requestedPatientId = searchParams.get("patientId");
    let donorId: string | null = requestedDonorId;
    let patientId: string | null = requestedPatientId;

    if (auth.user.role === "patient") {
      if (requestedDonorId || (requestedPatientId && requestedPatientId !== auth.user.userId)) {
        return Response.json({ success: false, error: "Forbidden" }, { status: 403 });
      }
      patientId = auth.user.userId;
      donorId = null;
    } else if (auth.user.role === "donor") {
      if (requestedPatientId || (requestedDonorId && requestedDonorId !== auth.user.userId)) {
        return Response.json({ success: false, error: "Forbidden" }, { status: 403 });
      }
      donorId = auth.user.userId;
      patientId = null;
    }

    const db = await getDb();
    const query: any = {};
    if (donorId) {
      query.$or = [
        { donorId: donorId },
        { donor_id: donorId }
      ];
    } else if (patientId) {
      query.$or = [
        { patientId: patientId },
        { patient_id: patientId }
      ];
    }

    const appointments = await db.collection("appointments").find(query).toArray();
    const boundaryFiltered = appointments.filter(
      (appt: any) => Boolean(appt?.isDemo) === Boolean(auth.user.isDemo)
    );
    let authorizedAppointments = boundaryFiltered;
    if (auth.user.role === "coordinator") {
      const coordinatorScope = await resolveCoordinatorScope(auth.user, db);
      authorizedAppointments = boundaryFiltered.filter((appt: any) =>
        isCoordinatorAuthorizedForRecord({ ...coordinatorScope, isDemo: Boolean(auth.user.isDemo) }, appt)
      );
    }
    let cleanAppointments = authorizedAppointments.map(({ _id, ...rest }: WithId<Document>) => rest);

    return Response.json(cleanAppointments);

  } catch (err: any) {
    console.error("Failed to fetch appointments:", err);
    return Response.json(
      { success: false, error: "Failed to fetch appointments" },
      { status: 500 }
    );
  }
}
