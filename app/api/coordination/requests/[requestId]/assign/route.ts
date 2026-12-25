import { authorizeCoordinator } from "../../../../../../lib/auth.ts";
import {
  extractNonEmptyString,
  isCoordinatorAuthorizedForRecord,
  resolveCoordinatorScope,
} from "../../../../../../lib/authorization/ownership.ts";
import { getCoordinationEngine } from "../../../../../../lib/coordination/engine.ts";
import { getPersistentDb } from "../../../../../../lib/mongodb.ts";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ requestId: string }> }
) {
  const auth = await authorizeCoordinator(req);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  const authUserId = extractNonEmptyString(auth.user.userId);
  if (!authUserId) {
    return Response.json(
      { success: false, error: "Forbidden: verifiable coordinator identity is required." },
      { status: 403 }
    );
  }

  const { requestId } = await params;
  if (!requestId || !requestId.trim()) {
    return Response.json(
      { success: false, error: "Missing required requestId" },
      { status: 400 }
    );
  }

  let body: any = {};
  const rawText = await req.text();
  if (rawText.trim()) {
    try {
      body = JSON.parse(rawText);
    } catch {
      return Response.json(
        { success: false, error: "Invalid JSON body" },
        { status: 400 }
      );
    }
  }

  const requestedAssigneeId = extractNonEmptyString(body?.coordinatorId);
  const allowReassign = Boolean(body?.reassign);
  const reason = extractNonEmptyString(body?.reason) || undefined;

  try {
    let resolvedScope = {
      orgId: extractNonEmptyString(auth.user.organizationId) || extractNonEmptyString(auth.user.orgId),
      siteId: extractNonEmptyString(auth.user.siteId),
    };
    let assigneeName: string | undefined = auth.user.name || undefined;

    const engine = getCoordinationEngine();
    try {
      const db = await getPersistentDb();
      const coordinatorMatches = await db
        .collection("coordinators")
        .find({ coordinatorId: authUserId })
        .toArray();
      const matchingCoordinators = coordinatorMatches.filter(
        (doc: any) => doc?.coordinatorId === authUserId
      );
      if (matchingCoordinators.length !== 1) {
        return Response.json(
          { success: false, error: "Forbidden: unique verifiable coordinator record is required." },
          { status: 403 }
        );
      }
      const callerDoc = matchingCoordinators[0];
      if (callerDoc?.role && callerDoc.role !== "coordinator") {
        return Response.json(
          { success: false, error: "Forbidden: invalid coordinator role binding." },
          { status: 403 }
        );
      }
      const sessionEmail = extractNonEmptyString(auth.user.email)?.toLowerCase() || null;
      const docEmail = extractNonEmptyString(callerDoc?.email)?.toLowerCase() || null;
      if ((sessionEmail || docEmail) && sessionEmail !== docEmail) {
        return Response.json(
          { success: false, error: "Forbidden: coordinator session email does not match coordinator record." },
          { status: 403 }
        );
      }

      if (Boolean(callerDoc?.isDemo) !== Boolean(auth.user.isDemo)) {
        return Response.json(
          { success: false, error: "Forbidden: demo/production identity mismatch." },
          { status: 403 }
        );
      }
      if (Boolean(callerDoc?.isSynthetic) !== Boolean(auth.user.isSynthetic)) {
        return Response.json(
          { success: false, error: "Forbidden: synthetic/clinical identity mismatch." },
          { status: 403 }
        );
      }

      resolvedScope = await resolveCoordinatorScope(auth.user, db);

      if (requestedAssigneeId && requestedAssigneeId !== authUserId) {
        const targetCoord = await db
          .collection("coordinators")
          .findOne({ coordinatorId: requestedAssigneeId });
        if (!targetCoord) {
          return Response.json(
            { success: false, error: `Target coordinator '${requestedAssigneeId}' not found` },
            { status: 404 }
          );
        }
        if (targetCoord.role && targetCoord.role !== "coordinator") {
          return Response.json(
            { success: false, error: "Forbidden: target user is not an authorized coordinator" },
            { status: 403 }
          );
        }
        if (!isCoordinatorAuthorizedForRecord(resolvedScope, targetCoord)) {
          return Response.json(
            { success: false, error: "Forbidden: target coordinator is outside your organization/site scope" },
            { status: 403 }
          );
        }
        const existingRequest = await engine.getStore().getRequest(requestId);
        if (existingRequest && !isCoordinatorAuthorizedForRecord(
          {
            orgId: extractNonEmptyString(targetCoord.organizationId) || extractNonEmptyString(targetCoord.orgId),
            siteId: extractNonEmptyString(targetCoord.siteId),
          },
          existingRequest
        )) {
          return Response.json(
            { success: false, error: "Forbidden: target coordinator is not authorized for this request's organization/site scope" },
            { status: 403 }
          );
        }
        assigneeName = extractNonEmptyString(targetCoord.name) || requestedAssigneeId;
      }
    } catch {
      if (requestedAssigneeId && requestedAssigneeId !== authUserId) {
        return Response.json(
          { success: false, error: "Coordinator directory unavailable to validate target assignee" },
          { status: 503 }
        );
      }
    }

    const updated = await engine.assignCoordinator(
      requestId,
      {
        userId: authUserId,
        role: "coordinator",
        email: auth.user.email,
        organizationId: resolvedScope.orgId || undefined,
        orgId: resolvedScope.orgId || undefined,
        siteId: resolvedScope.siteId || undefined,
        ...(auth.user.isDemo === true ? { isDemo: true } : {}),
        ...(auth.user.isSynthetic === true ? { isSynthetic: true } : {}),
      },
      {
        assigneeCoordinatorId: requestedAssigneeId || authUserId,
        assigneeCoordinatorName: assigneeName,
        allowReassign,
        reason,
      }
    );

    const sanitizeCandidate = (c: any) => {
      const { rawPhone, ...rest } = c;
      return {
        ...rest,
        phoneMasked: c.rawPhone || undefined,
      };
    };

    const sanitizedCandidates = (updated.candidates || []).map(sanitizeCandidate);
    const sanitizedBackupCandidates = (updated.backupCandidates || []).map(sanitizeCandidate);

    return Response.json({
      success: true,
      request: {
        ...updated,
        candidates: sanitizedCandidates,
        backupCandidates: sanitizedBackupCandidates,
        backupCandidatesCount: sanitizedBackupCandidates.length,
      },
    });
  } catch (err: any) {
    const message = err?.message || "Failed to assign coordinator";
    const status =
      err?.name === "CoordinationPersistenceUnavailableError"
        ? 503
        : message.includes("not found")
        ? 404
        : message.startsWith("Unauthorized") || message.startsWith("Forbidden")
        ? 403
        : message.startsWith("Conflict")
        ? 409
        : 400;
    return Response.json({ success: false, error: message }, { status });
  }
}
