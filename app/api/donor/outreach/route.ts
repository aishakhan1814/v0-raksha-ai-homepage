import { authorizeRequest } from "../../../../lib/auth.ts";
import { extractScope, isCoordinatorScopeAuthorized } from "../../../../lib/authorization/ownership.ts";
import { getCoordinationEngine } from "../../../../lib/coordination/engine.ts";
import { getPersistentDb } from "../../../../lib/mongodb.ts";

export async function GET(req: Request) {
  const auth = await authorizeRequest(req, ["donor"]);
  if (auth.errorResponse) return auth.errorResponse;

  try {
    const donorId = auth.user.userId;
    const engine = getCoordinationEngine();
    const requests = await engine.getStore().listRequests();
    const db = await getPersistentDb();

    const appointments = await db
      .collection("appointments")
      .find({ $or: [{ donorId }, { donor_id: donorId }] })
      .toArray();

    const apptByRequestId = new Map<string, any>();
    for (const appt of appointments) {
      if (Boolean(appt?.isDemo) !== Boolean(auth.user.isDemo)) continue;
      if (Boolean(appt?.isSynthetic) !== Boolean(auth.user.isSynthetic)) continue;
      if (typeof appt?.requestId === "string" && appt.requestId) {
        apptByRequestId.set(appt.requestId, appt);
      }
    }

    const donorScope = extractScope(auth.user);
    const items = [];

    for (const reqRecord of requests) {
      if (Boolean((reqRecord as any).isDemo) !== Boolean(auth.user.isDemo)) continue;
      if (Boolean((reqRecord as any).isSynthetic) !== Boolean(auth.user.isSynthetic)) continue;

      if (donorScope.orgId || donorScope.siteId) {
        const reqScope = extractScope(reqRecord);
        if (reqScope.orgId || reqScope.siteId) {
          if (
            !isCoordinatorScopeAuthorized(
              {
                ...donorScope,
                isDemo: Boolean(auth.user.isDemo),
                isSynthetic: Boolean(auth.user.isSynthetic),
              },
              {
                ...reqScope,
                isDemo: Boolean((reqRecord as any).isDemo),
                isSynthetic: Boolean((reqRecord as any).isSynthetic),
              }
            )
          ) {
            continue;
          }
        }
      }

      const candidate = (reqRecord.candidates || []).find(
        (c) => c.donorId === donorId && c.selectedForOutreach === true
      );
      if (!candidate) continue;

      const isApproved =
        Array.isArray(reqRecord.approvedCandidateIds) &&
        reqRecord.approvedCandidateIds.includes(donorId);
      if (!isApproved && candidate.responseStatus === "PENDING") continue;

      const appt = apptByRequestId.get(reqRecord.requestId);

      // Strict donor data minimization: expose ONLY safe request logistics and this donor's own status.
      // Never expose other donors, clinical events, lab reports, or patient personal contact data.
      items.push({
        requestId: reqRecord.requestId,
        requestStatus: reqRecord.status,
        bloodGroup: reqRecord.input?.bloodGroup || candidate.bloodGroup,
        unitsRequired: reqRecord.input?.unitsRequired || 1,
        urgency: reqRecord.input?.urgency || "URGENT",
        hospital: reqRecord.input?.hospital || "Hospital",
        city: reqRecord.input?.city || "Hyderabad",
        distanceKm: typeof candidate.distanceKm === "number" ? candidate.distanceKm : null,
        responseStatus: candidate.responseStatus,
        respondedAt: candidate.respondedAt || null,
        responseChannel: candidate.responseChannel || null,
        outreachDispatchedAt: reqRecord.outreachDispatchedAt || null,
        responseDeadline: reqRecord.responseDeadline || null,
        appointment: appt
          ? {
              appointmentId: appt.appointmentId,
              scheduledAt: appt.scheduledAt,
              hospitalName: appt.hospitalName,
              reportingLocation: appt.reportingLocation || appt.hospitalName,
              preparationInstructions: Array.isArray(appt.preparationInstructions)
                ? appt.preparationInstructions
                : [],
              coordinatorNotes: appt.coordinatorNotes || null,
              donorConfirmed: Boolean(appt.donorConfirmed),
              status: appt.status || "scheduled",
            }
          : null,
      });
    }

    items.sort((a, b) =>
      String(b.outreachDispatchedAt || b.responseDeadline || "").localeCompare(
        String(a.outreachDispatchedAt || a.responseDeadline || "")
      )
    );

    return Response.json({
      success: true,
      outreachRequests: items,
    });
  } catch (err: any) {
    const isDbError =
      err?.name === "DatabasePersistenceUnavailableError" ||
      err?.name === "CoordinationPersistenceUnavailableError";
    return Response.json(
      { success: false, error: isDbError ? err.message : "Failed to load donor outreach invitations" },
      { status: isDbError ? 503 : 500 }
    );
  }
}
