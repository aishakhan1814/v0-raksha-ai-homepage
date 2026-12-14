import {
  mapRagManagementError,
  resolveVerifiedCoordinatorRagContext,
} from "../../../../../../lib/rag/api-scope.ts";
import { publishRagDocumentVersion } from "../../../../../../lib/rag/knowledge-base.ts";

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
    const published = await publishRagDocumentVersion(
      ctx.db,
      ctx.scope,
      ctx.coordinatorId,
      {
        documentId: decodeURIComponent(documentId),
        version: body?.version,
        expectedActiveVersion: body?.expectedActiveVersion,
      }
    );

    return Response.json({
      success: true,
      scope: ctx.scope,
      published,
    });
  } catch (err) {
    return mapRagManagementError(err);
  }
}
