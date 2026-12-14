import {
  mapRagManagementError,
  resolveVerifiedCoordinatorRagContext,
} from "../../../../../../lib/rag/api-scope.ts";
import { saveDraftRagDocument } from "../../../../../../lib/rag/knowledge-base.ts";

export async function POST(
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
    const created = await saveDraftRagDocument(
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
        expectedLatestVersion: body?.expectedLatestVersion,
      },
      "new_version"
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
