import { authorizeRequest } from "../../../../../../../../lib/auth.ts";
import {
  extractNonEmptyString,
  extractScope,
  isCoordinatorScopeAuthorized,
  verifyAndResolvePersistedStaffScope,
} from "../../../../../../../../lib/authorization/ownership.ts";
import { getCoordinationEngine } from "../../../../../../../../lib/coordination/engine.ts";
import { getPersistentDb } from "../../../../../../../../lib/mongodb.ts";

const VALID_DECISIONS = new Set(["PROCEED", "HOLD", "REJECT"]);

export async function POST(
  req: Request,
  { params }: { params: Promise<{ requestId: string; reportId: string }> }
) {
  // Strictly coordinator-only separate clinical-coordination decision.
  const auth = await authorizeRequest(req, ["coordinator"]);
  if (auth.errorResponse) return auth.errorResponse;

  const authUserId = extractNonEmptyString(auth.user.userId);
  if (!authUserId) {
    return Response.json({ success: false, error: "Forbidden: coordinator identity required" }, { status: 403 });
  }

  const { requestId, reportId } = await params;
  let body: any = {};
  try {
    body = await req.json();
  } catch {
    return Response.json({ success: false, error: "Invalid JSON body" }, { status: 400 });
  }

  const decision = typeof body?.decision === "string" ? body.decision.trim().toUpperCase() : "";
  const decisionNotes = extractNonEmptyString(body?.decisionNotes) || undefined;

  if (!VALID_DECISIONS.has(decision)) {
    return Response.json(
      { success: false, error: "Invalid decision. Must be 'PROCEED', 'HOLD', or 'REJECT'" },
      { status: 400 }
    );
  }

  try {
    const db = await getPersistentDb();
    const verified = await verifyAndResolvePersistedStaffScope(auth.user, db);
    if ("error" in verified) {
      return Response.json({ success: false, error: verified.error }, { status: verified.status });
    }

    const engine = getCoordinationEngine();
    const reqRecord = await engine.getStore().getRequest(requestId);
    if (!reqRecord) {
      return Response.json({ success: false, error: `Blood request '${requestId}' not found` }, { status: 404 });
    }
    if (Boolean((reqRecord as any).isDemo) !== Boolean(auth.user.isDemo)) {
      return Response.json({ success: false, error: "Forbidden: demo/production boundary mismatch" }, { status: 403 });
    }
    if (Boolean((reqRecord as any).isSynthetic) !== Boolean(auth.user.isSynthetic)) {
      return Response.json({ success: false, error: "Forbidden: synthetic/clinical boundary mismatch" }, { status: 403 });
    }
    if (!isCoordinatorScopeAuthorized(verified.scope, extractScope(reqRecord))) {
      return Response.json({ success: false, error: "Forbidden: request outside coordinator scope" }, { status: 403 });
    }
    if (reqRecord.assignedCoordinatorId && reqRecord.assignedCoordinatorId !== authUserId) {
      return Response.json(
        { success: false, error: "Forbidden: only the assigned coordinator can record a decision on this report" },
        { status: 403 }
      );
    }

    const report = await db.collection("pre_lab_reports").findOne({ requestId, reportId });
    if (
      !report ||
      Boolean(report.isDemo) !== Boolean(auth.user.isDemo) ||
      Boolean(report.isSynthetic) !== Boolean(auth.user.isSynthetic)
    ) {
      return Response.json({ success: false, error: "Pre-lab report not found" }, { status: 404 });
    }

    if (report.coordinatorDecision) {
      if (
        report.coordinatorDecision.decision === decision &&
        (report.coordinatorDecision.decisionNotes || undefined) === decisionNotes
      ) {
        const { _id, syntheticPdf, ...rest } = report;
        return Response.json({
          success: true,
          duplicate: true,
          message: "Coordinator decision already recorded idempotently.",
          report: {
            ...rest,
            readOnly: true,
            syntheticPdf: syntheticPdf
              ? {
                  fileName: syntheticPdf.fileName,
                  mimeType: syntheticPdf.mimeType,
                  sizeBytes: syntheticPdf.sizeBytes,
                  sha256: syntheticPdf.sha256,
                  downloadUrl: `/api/coordination/requests/${encodeURIComponent(requestId)}/pre-lab/${encodeURIComponent(reportId)}/pdf`,
                }
              : null,
          },
        });
      }
      return Response.json(
        {
          success: false,
          error: `Conflict: Coordinator decision '${report.coordinatorDecision.decision}' already recorded for report '${reportId}'.`,
        },
        { status: 409 }
      );
    }

    const nowIso = new Date().toISOString();
    const coordinatorDecision = {
      decision,
      ...(decisionNotes ? { decisionNotes } : {}),
      decidedBy: authUserId,
      decidedAt: nowIso,
    };

    // Update ONLY the separate coordinatorDecision fields; lab values & syntheticPdf remain immutable.
    await db.collection("pre_lab_reports").updateOne(
      { requestId, reportId },
      { $set: { coordinatorDecision, updatedAt: nowIso } }
    );

    const updated = await db.collection("pre_lab_reports").findOne({ requestId, reportId });
    const { _id, syntheticPdf, ...rest } = updated || { ...report, coordinatorDecision };

    return Response.json({
      success: true,
      message: `Coordinator decision '${decision}' recorded separately on read-only pre-lab report.`,
      report: {
        ...rest,
        readOnly: true,
        syntheticPdf: syntheticPdf
          ? {
              fileName: syntheticPdf.fileName,
              mimeType: syntheticPdf.mimeType,
              sizeBytes: syntheticPdf.sizeBytes,
              sha256: syntheticPdf.sha256,
              downloadUrl: `/api/coordination/requests/${encodeURIComponent(requestId)}/pre-lab/${encodeURIComponent(reportId)}/pdf`,
            }
          : null,
      },
    });
  } catch (err: any) {
    const isDbError =
      err?.name === "DatabasePersistenceUnavailableError" ||
      err?.name === "CoordinationPersistenceUnavailableError";
    return Response.json(
      { success: false, error: isDbError ? err.message : err?.message || "Failed to record coordinator decision" },
      { status: isDbError ? 503 : 500 }
    );
  }
}
