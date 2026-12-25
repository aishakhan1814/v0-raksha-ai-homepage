import { authorizeRequest } from "../../../../../../../../lib/auth.ts";
import {
  extractScope,
  isCoordinatorScopeAuthorized,
  verifyAndResolvePersistedStaffScope,
} from "../../../../../../../../lib/authorization/ownership.ts";
import { getCoordinationEngine } from "../../../../../../../../lib/coordination/engine.ts";
import { getPersistentDb } from "../../../../../../../../lib/mongodb.ts";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ requestId: string; reportId: string }> }
) {
  // Strictly lab & coordinator only; donors/patients must receive 403 Forbidden.
  const auth = await authorizeRequest(req, ["coordinator", "lab"]);
  if (auth.errorResponse) return auth.errorResponse;

  try {
    const { requestId, reportId } = await params;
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
        { success: false, error: "Forbidden: synthetic PDF report is restricted to the assigned coordinator" },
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

    const base64Data = report?.syntheticPdf?.base64Data;
    if (typeof base64Data !== "string" || !base64Data) {
      return Response.json({ success: false, error: "Synthetic PDF not found" }, { status: 404 });
    }

    const pdfBytes = Buffer.from(base64Data, "base64");
    const safeFileName = String(report.syntheticPdf.fileName || `${reportId}.pdf`).replace(/[^A-Za-z0-9._-]/g, "_");

    return new Response(pdfBytes, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${safeFileName}"`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store, max-age=0",
      },
    });
  } catch (err: any) {
    const isDbError =
      err?.name === "DatabasePersistenceUnavailableError" ||
      err?.name === "CoordinationPersistenceUnavailableError";
    return Response.json(
      { success: false, error: isDbError ? err.message : "Failed to load synthetic PDF" },
      { status: isDbError ? 503 : 500 }
    );
  }
}
