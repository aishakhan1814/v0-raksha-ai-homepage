import {
  mapRagManagementError,
  resolveVerifiedCoordinatorRagContext,
} from "../../../../../lib/rag/api-scope.ts";
import {
  getAuthorizedRagDocumentDetail,
  saveDraftRagDocument,
} from "../../../../../lib/rag/knowledge-base.ts";

export async function GET(
  request: Request,
  context: { params: Promise<{ documentId: string }> }
) {
  const ctx = await resolveVerifiedCoordinatorRagContext(request);
  if ("errorResponse" in ctx) {
    return ctx.errorResponse;
  }

  const { documentId } = await context.params;
  try {
    const detail = await getAuthorizedRagDocumentDetail(
      ctx.db,
      ctx.scope,
      decodeURIComponent(documentId)
    );
    return Response.json({
      success: true,
      scope: ctx.scope,
      ...detail,
    });
  } catch (err) {
    return mapRagManagementError(err);
  }
}

export async function PUT(
  request: Request,
  context: { params: Promise<{ documentId: string }> }
) {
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

  const { documentId } = await context.params;
  try {
    const updated = await saveDraftRagDocument(
      ctx.db,
      ctx.scope,
      ctx.coordinatorId,
      {
        documentId: decodeURIComponent(documentId),
        title: body?.title,
        category: body?.category,
        version: body?.version,
        markdownContent: body?.markdownContent,
        sourceReference: body?.sourceReference,
        effectiveDate: body?.effectiveDate ?? null,
        publicationDate: body?.publicationDate ?? null,
        visibility: body?.visibility,
      },
      "update_draft"
    );
    return Response.json({
      success: true,
      scope: ctx.scope,
      document: updated,
    });
  } catch (err) {
    return mapRagManagementError(err);
  }
}
