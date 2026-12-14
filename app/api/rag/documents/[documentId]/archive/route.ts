import {
  mapRagManagementError,
  resolveVerifiedCoordinatorRagContext,
} from "../../../../../../lib/rag/api-scope.ts";
import { archiveRagDocumentVersion } from "../../../../../../lib/rag/knowledge-base.ts";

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
    body = await request.json().catch(() => ({}));
  } catch {
    body = {};
  }

  const { documentId } = await context.params;
  try {
    const archived = await archiveRagDocumentVersion(
      ctx.db,
      ctx.scope,
      ctx.coordinatorId,
      {
        documentId: decodeURIComponent(documentId),
        version: body?.version,
      }
    );

    return Response.json({
      success: true,
      scope: ctx.scope,
      archived,
    });
  } catch (err) {
    return mapRagManagementError(err);
  }
}
