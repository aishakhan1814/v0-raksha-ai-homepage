import {
  mapRagManagementError,
  resolveVerifiedCoordinatorRagContext,
} from "../../../../lib/rag/api-scope.ts";
import {
  listAuthorizedRagDocuments,
  saveDraftRagDocument,
} from "../../../../lib/rag/knowledge-base.ts";

export async function GET(request: Request) {
  const ctx = await resolveVerifiedCoordinatorRagContext(request);
  if ("errorResponse" in ctx) {
    return ctx.errorResponse;
  }

  try {
    const result = await listAuthorizedRagDocuments(ctx.db, ctx.scope);
    return Response.json({
      success: true,
      scope: ctx.scope,
      documents: result.documents,
      auditLogs: result.auditLogs,
    });
  } catch (err) {
    return mapRagManagementError(err);
  }
}

export async function POST(request: Request) {
  const ctx = await resolveVerifiedCoordinatorRagContext(request);
  if ("errorResponse" in ctx) {
    return ctx.errorResponse;
  }

  let body: any = {};
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { success: false, error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  try {
    // Never trust client-supplied organizationId, orgId, siteId, or isDemo.
    const created = await saveDraftRagDocument(
      ctx.db,
      ctx.scope,
      ctx.coordinatorId,
      {
        documentId: body?.documentId,
        title: body?.title,
        category: body?.category,
        version: body?.version || "1.0",
        markdownContent: body?.markdownContent,
        sourceReference: body?.sourceReference,
        effectiveDate: body?.effectiveDate ?? null,
        publicationDate: body?.publicationDate ?? null,
        visibility: body?.visibility,
      },
      "create"
    );

    return Response.json(
      {
        success: true,
        scope: ctx.scope,
        document: created,
      },
      { status: 201 }
    );
  } catch (err) {
    return mapRagManagementError(err);
  }
}
