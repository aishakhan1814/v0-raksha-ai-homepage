import { authorizeRequest } from "../../../../../../lib/auth.ts";
import { getCoordinationEngine } from "../../../../../../lib/coordination/engine.ts";
import { getPersistentDb } from "../../../../../../lib/mongodb.ts";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ requestId: string }> }
) {
  const auth = await authorizeRequest(req, ["coordinator", "patient"]);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  const { requestId } = await params;
  let body: any = {};
  try {
    body = await req.json();
  } catch {}

  try {
    const engine = getCoordinationEngine();
    const actor = {
      userId: auth.user.userId,
      role: auth.user.role as any,
      email: auth.user.email,
      organizationId: auth.user.organizationId,
      orgId: auth.user.orgId,
      siteId: auth.user.siteId,
      ...(auth.user.isDemo === true ? { isDemo: true } : {}),
      ...(auth.user.isSynthetic === true ? { isSynthetic: true } : {}),
    };

    const requestsAntibodyUpdate =
      body?.antibodyHistoryStatus !== undefined ||
      body?.antibodyHistory !== undefined ||
      body?.antibodyHistorySource !== undefined;

    if (requestsAntibodyUpdate) {
      if (auth.user.role !== "coordinator") {
        return Response.json(
          {
            success: false,
            error: "Forbidden: only an authenticated coordinator may verify patient antibody history",
          },
          { status: 403 }
        );
      }

      const db = await getPersistentDb();
      const coordMatches = await db.collection("coordinators").find({ coordinatorId: auth.user.userId }).toArray();
      const matchingCoords = coordMatches.filter((doc: any) => doc?.coordinatorId === auth.user.userId);
      const coordinatorDoc = matchingCoords.length === 1 ? matchingCoords[0] : null;
      const isPersistedCoordinator =
        Boolean(coordinatorDoc) &&
        (!coordinatorDoc.role || coordinatorDoc.role === "coordinator") &&
        Boolean(coordinatorDoc?.isSynthetic) === Boolean(auth.user.isSynthetic) &&
        (!auth.user.email ||
          !coordinatorDoc.email ||
          String(auth.user.email).toLowerCase() === String(coordinatorDoc.email).toLowerCase());

      if (!isPersistedCoordinator) {
        return Response.json(
          {
            success: false,
            error: "Forbidden: coordinator_recorded provenance requires an authenticated persisted coordinator record",
          },
          { status: 403 }
        );
      }

      await engine.setCoordinatorVerifiedAntibodyHistory(requestId, actor, {
        antibodyHistoryStatus: body.antibodyHistoryStatus,
        ...(body.antibodyHistory !== undefined ? { antibodyHistory: body.antibodyHistory } : {}),
      });
    }

    const updated = await engine.generateMatches(
      requestId,
      actor,
      {
        maxCandidates: body.maxCandidates !== undefined ? body.maxCandidates : 5,
        maxDistanceKm: body.maxDistanceKm !== undefined ? body.maxDistanceKm : 100
      }
    );

    return Response.json({
      success: true,
      message:
        updated.clinicalMatchingStatus?.status === "BLOCKED" ||
        updated.clinicalMatchingStatus?.status === "REVIEW"
          ? "Clinical antibody history is not recorded or unresolved; no automated candidates were shortlisted pending coordinator review."
          : `Generated ${updated.candidates.length} compatible candidates; deterministic order was retained.`,
      request: updated
    });
  } catch (err: any) {
    return Response.json(
      { success: false, error: err.message || "Failed to generate matches" },
      { status: 400 }
    );
  }
}
