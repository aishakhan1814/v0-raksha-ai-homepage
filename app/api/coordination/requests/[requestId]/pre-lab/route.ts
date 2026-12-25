import crypto from "crypto";
import { authorizeRequest } from "../../../../../../lib/auth.ts";
import {
  extractNonEmptyString,
  extractScope,
  isCoordinatorScopeAuthorized,
  verifyAndResolvePersistedStaffScope,
} from "../../../../../../lib/authorization/ownership.ts";
import { getCoordinationEngine } from "../../../../../../lib/coordination/engine.ts";
import { getPersistentDb } from "../../../../../../lib/mongodb.ts";
import { createInAppNotificationIdempotent } from "../../../../../../lib/notifications/in-app.ts";
import {
  buildSyntheticPreLabPdf,
  validateUploadedSyntheticPdf,
} from "../../../../../../lib/notifications/synthetic-pdf.ts";

const VALID_PRELAB_OUTCOMES = new Set(["CLEARED", "HOLD", "INCOMPATIBLE"]);
const VALID_ANTIBODY_SCREENS = new Set(["NEGATIVE", "POSITIVE", "INDETERMINATE"]);
const VALID_CROSSMATCH = new Set(["COMPATIBLE", "INCOMPATIBLE", "PENDING"]);

function sanitizeReportForRead(report: any) {
  const { _id, syntheticPdf, ...rest } = report;
  return {
    ...rest,
    readOnly: true,
    syntheticPdf: syntheticPdf
      ? {
          fileName: syntheticPdf.fileName,
          mimeType: syntheticPdf.mimeType,
          sizeBytes: syntheticPdf.sizeBytes,
          sha256: syntheticPdf.sha256,
          downloadUrl: `/api/coordination/requests/${encodeURIComponent(report.requestId)}/pre-lab/${encodeURIComponent(report.reportId)}/pdf`,
        }
      : null,
  };
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ requestId: string }> }
) {
  // Strictly lab and coordinator only; donors and patients receive 403 Forbidden.
  const auth = await authorizeRequest(req, ["coordinator", "lab"]);
  if (auth.errorResponse) return auth.errorResponse;

  try {
    const { requestId } = await params;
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
      return Response.json({ success: false, error: "Forbidden: request outside staff scope" }, { status: 403 });
    }
    if (
      auth.user.role === "coordinator" &&
      reqRecord.assignedCoordinatorId &&
      reqRecord.assignedCoordinatorId !== auth.user.userId
    ) {
      return Response.json(
        { success: false, error: "Forbidden: pre-lab reports are restricted to the assigned coordinator" },
        { status: 403 }
      );
    }

    const reports = await db
      .collection("pre_lab_reports")
      .find({ requestId })
      .sort({ submittedAt: -1 })
      .toArray();

    const visible = reports
      .filter(
        (r: any) =>
          Boolean(r?.isDemo) === Boolean(auth.user.isDemo) &&
          Boolean(r?.isSynthetic) === Boolean(auth.user.isSynthetic)
      )
      .map(sanitizeReportForRead);

    return Response.json({
      success: true,
      reports: visible,
    });
  } catch (err: any) {
    const isDbError =
      err?.name === "DatabasePersistenceUnavailableError" ||
      err?.name === "CoordinationPersistenceUnavailableError";
    return Response.json(
      { success: false, error: isDbError ? err.message : "Failed to load pre-lab reports" },
      { status: isDbError ? 503 : 500 }
    );
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ requestId: string }> }
) {
  // Separation of duties: only lab staff submit pre-lab reports & synthetic PDFs.
  const auth = await authorizeRequest(req, ["lab"]);
  if (auth.errorResponse) return auth.errorResponse;

  const authUserId = extractNonEmptyString(auth.user.userId);
  if (!authUserId) {
    return Response.json({ success: false, error: "Forbidden: verifiable lab staff identity required" }, { status: 403 });
  }

  const { requestId } = await params;
  let body: any = {};
  try {
    body = await req.json();
  } catch {
    return Response.json({ success: false, error: "Invalid JSON body" }, { status: 400 });
  }

  const donorId = extractNonEmptyString(body?.donorId);
  const preLabOutcome = typeof body?.preLabOutcome === "string" ? body.preLabOutcome.trim().toUpperCase() : "";
  const aboConfirmed = extractNonEmptyString(body?.aboConfirmed);
  const antibodyScreen =
    typeof body?.antibodyScreen === "string" ? body.antibodyScreen.trim().toUpperCase() : "NEGATIVE";
  const crossmatchStatus =
    typeof body?.crossmatchStatus === "string" ? body.crossmatchStatus.trim().toUpperCase() : "PENDING";
  const unitId = extractNonEmptyString(body?.unitId) || undefined;
  const findingsSummary =
    extractNonEmptyString(body?.findingsSummary) ||
    "Simulated pre-lab compatibility and viral marker screen completed.";
  const customIdempKey = extractNonEmptyString(body?.idempotencyKey);

  if (!donorId || !aboConfirmed) {
    return Response.json(
      { success: false, error: "donorId and aboConfirmed are required" },
      { status: 400 }
    );
  }
  if (!VALID_PRELAB_OUTCOMES.has(preLabOutcome)) {
    return Response.json(
      { success: false, error: "Invalid preLabOutcome. Must be 'CLEARED', 'HOLD', or 'INCOMPATIBLE'" },
      { status: 400 }
    );
  }
  if (!VALID_ANTIBODY_SCREENS.has(antibodyScreen)) {
    return Response.json(
      { success: false, error: "Invalid antibodyScreen. Must be 'NEGATIVE', 'POSITIVE', or 'INDETERMINATE'" },
      { status: 400 }
    );
  }
  if (!VALID_CROSSMATCH.has(crossmatchStatus)) {
    return Response.json(
      { success: false, error: "Invalid crossmatchStatus. Must be 'COMPATIBLE', 'INCOMPATIBLE', or 'PENDING'" },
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
      return Response.json({ success: false, error: "Forbidden: request outside lab staff scope" }, { status: 403 });
    }

    const allowedStates = new Set([
      "PARTIALLY_ACCEPTED",
      "ACCEPTED_FULFILLED",
      "ESCALATED",
    ]);
    if (!allowedStates.has(reqRecord.status)) {
      return Response.json(
        { success: false, error: `Cannot submit pre-lab report while request is in status '${reqRecord.status}'` },
        { status: 400 }
      );
    }

    const candidate = (reqRecord.candidates || []).find((c) => c.donorId === donorId);
    if (!candidate || candidate.responseStatus !== "ACCEPTED") {
      return Response.json(
        { success: false, error: `Donor '${donorId}' must have ACCEPTED before submitting pre-lab results` },
        { status: 409 }
      );
    }

    const col = db.collection("pre_lab_reports");
    if (typeof col.createIndex === "function") {
      await col.createIndex({ submissionKey: 1 }, { unique: true, sparse: true }).catch(() => {});
      await col.createIndex({ reportId: 1 }, { unique: true, sparse: true }).catch(() => {});
    }

    const submissionKey = customIdempKey
      ? `PRELAB:${requestId}:${customIdempKey}`
      : `PRELAB:${requestId}:${donorId}:${unitId || "ASSESSMENT"}`;

    const existing = await col.findOne({ submissionKey });
    if (existing) {
      const matchesSame =
        existing.donorId === donorId &&
        existing.preLabOutcome === preLabOutcome &&
        existing.aboConfirmed === aboConfirmed &&
        existing.antibodyScreen === antibodyScreen &&
        existing.crossmatchStatus === crossmatchStatus;
      if (matchesSame) {
        // Ensure coordinator notification exists idempotently without duplicating
        const assignedCoordId = extractNonEmptyString(reqRecord.assignedCoordinatorId);
        if (assignedCoordId) {
          const reqScope = extractScope(reqRecord);
          await createInAppNotificationIdempotent(db, {
            dedupKey: `PRE_LAB_REPORT:${requestId}:${existing.reportId}`,
            userId: assignedCoordId,
            recipientRole: "coordinator",
            organizationId: reqScope.orgId || verified.scope.orgId || undefined,
            orgId: reqScope.orgId || verified.scope.orgId || undefined,
            siteId: reqScope.siteId || verified.scope.siteId || undefined,
            isDemo: Boolean((reqRecord as any).isDemo),
            ...(Boolean((reqRecord as any).isSynthetic) ? { isSynthetic: true } : {}),
            type: "PRE_LAB_REPORT",
            title: `Pre-Lab Report Ready (${requestId})`,
            message: `Lab submitted ${existing.preLabOutcome} pre-lab result & synthetic PDF for donor ${donorId}. Review report and record coordinator decision.`,
            requestId,
            relatedEntityId: existing.reportId,
            metadata: {
              reportId: existing.reportId,
              requestId,
              donorId,
              unitId: existing.unitId || null,
              preLabOutcome: existing.preLabOutcome,
              aboConfirmed: existing.aboConfirmed,
              antibodyScreen: existing.antibodyScreen,
              crossmatchStatus: existing.crossmatchStatus,
              pdfUrl: `/api/coordination/requests/${encodeURIComponent(requestId)}/pre-lab/${encodeURIComponent(existing.reportId)}/pdf`,
              readOnly: true,
            },
          });
        }
        return Response.json({
          success: true,
          duplicate: true,
          message: "Pre-lab report already recorded idempotently.",
          report: sanitizeReportForRead(existing),
          notifiedCoordinatorId: assignedCoordId || null,
        });
      }
      return Response.json(
        {
          success: false,
          error: `Conflict: A pre-lab report with key '${submissionKey}' already exists with different results.`,
        },
        { status: 409 }
      );
    }

    const nowIso = new Date().toISOString();
    const reportId = `LABRPT-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const reqScope = extractScope(reqRecord);
    const orgId = reqScope.orgId || verified.scope.orgId || undefined;
    const siteId = reqScope.siteId || verified.scope.siteId || undefined;

    let syntheticPdf;
    try {
      if (typeof body?.syntheticPdfBase64 === "string" && body.syntheticPdfBase64.trim()) {
        syntheticPdf = validateUploadedSyntheticPdf(body.syntheticPdfBase64, body.fileName);
      } else {
        syntheticPdf = buildSyntheticPreLabPdf({
          reportId,
          requestId,
          donorId,
          unitId,
          preLabOutcome,
          aboConfirmed,
          antibodyScreen,
          crossmatchStatus,
          findingsSummary,
          submittedBy: authUserId,
          submittedAt: nowIso,
          organizationId: orgId,
          siteId,
        });
      }
    } catch (pdfErr: any) {
      return Response.json(
        { success: false, error: pdfErr?.message || "Invalid synthetic PDF payload" },
        { status: 400 }
      );
    }

    const assignedCoordId = extractNonEmptyString(reqRecord.assignedCoordinatorId);
    const reportDoc = {
      reportId,
      submissionKey,
      requestId,
      donorId,
      ...(unitId ? { unitId } : {}),
      ...(orgId ? { organizationId: orgId, orgId } : {}),
      ...(siteId ? { siteId } : {}),
      isDemo: Boolean((reqRecord as any).isDemo),
      ...(Boolean((reqRecord as any).isSynthetic) ? { isSynthetic: true } : {}),
      assignedCoordinatorId: assignedCoordId || null,
      submittedBy: authUserId,
      submittedByRole: "lab",
      submittedAt: nowIso,
      preLabOutcome,
      aboConfirmed,
      antibodyScreen,
      crossmatchStatus,
      findingsSummary,
      syntheticPdf,
      coordinatorDecision: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    try {
      await col.updateOne(
        { submissionKey },
        { $setOnInsert: reportDoc },
        { upsert: true }
      );
    } catch (err: any) {
      if (err?.code === 11000) {
        const winner = await col.findOne({ submissionKey });
        if (winner) {
          return Response.json({
            success: true,
            duplicate: true,
            message: "Pre-lab report already recorded.",
            report: sanitizeReportForRead(winner),
            notifiedCoordinatorId: assignedCoordId || null,
          });
        }
      }
      throw err;
    }

    // Notify ONLY the assigned coordinator (never broadcast to all coordinators or expose to donors)
    let notificationCreated = false;
    if (assignedCoordId) {
      const notifRes = await createInAppNotificationIdempotent(db, {
        dedupKey: `PRE_LAB_REPORT:${requestId}:${reportId}`,
        userId: assignedCoordId,
        recipientRole: "coordinator",
        organizationId: orgId,
        orgId,
        siteId,
        isDemo: Boolean((reqRecord as any).isDemo),
        ...(Boolean((reqRecord as any).isSynthetic) ? { isSynthetic: true } : {}),
        type: "PRE_LAB_REPORT",
        title: `Pre-Lab Report Ready (${requestId})`,
        message: `Lab submitted ${preLabOutcome} pre-lab result & synthetic PDF for donor ${donorId}. Open read-only report to record your decision.`,
        requestId,
        relatedEntityId: reportId,
        metadata: {
          reportId,
          requestId,
          donorId,
          unitId: unitId || null,
          preLabOutcome,
          aboConfirmed,
          antibodyScreen,
          crossmatchStatus,
          pdfUrl: `/api/coordination/requests/${encodeURIComponent(requestId)}/pre-lab/${encodeURIComponent(reportId)}/pdf`,
          readOnly: true,
        },
      });
      notificationCreated = notifRes.created;
    }

    return Response.json(
      {
        success: true,
        message: assignedCoordId
          ? `Pre-lab result & synthetic PDF submitted; assigned coordinator '${assignedCoordId}' notified.`
          : "Pre-lab result & synthetic PDF submitted (no assigned coordinator to notify).",
        report: sanitizeReportForRead(reportDoc),
        notifiedCoordinatorId: assignedCoordId || null,
        notificationCreated,
      },
      { status: 201 }
    );
  } catch (err: any) {
    const isDbError =
      err?.name === "DatabasePersistenceUnavailableError" ||
      err?.name === "CoordinationPersistenceUnavailableError";
    return Response.json(
      { success: false, error: isDbError ? err.message : err?.message || "Failed to submit pre-lab report" },
      { status: isDbError ? 503 : 500 }
    );
  }
}
