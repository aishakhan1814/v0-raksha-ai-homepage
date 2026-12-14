import { authorizeCoordinator } from "../auth.ts";
import { verifyAndResolvePersistedStaffScope } from "../authorization/ownership.ts";
import { getPersistentDb } from "../mongodb.ts";
import {
  RagIngestionError,
  RagNotFoundError,
  RagReadOnlyError,
  RagScopeError,
  RagTransactionRequiredError,
  RagVersionConflictError,
  type VerifiedRagScope,
} from "./knowledge-base.ts";

export async function resolveVerifiedCoordinatorRagContext(request: Request): Promise<
  | {
      errorResponse: Response;
    }
  | {
      db: any;
      coordinatorId: string;
      scope: VerifiedRagScope;
    }
> {
  const auth = await authorizeCoordinator(request);
  if (auth.errorResponse) {
    return { errorResponse: auth.errorResponse };
  }

  try {
    const db = await getPersistentDb();
    const scopeResult = await verifyAndResolvePersistedStaffScope(auth.user, db, {
      requirePersistedScope: true,
    });
    if ("error" in scopeResult) {
      return {
        errorResponse: Response.json(
          { success: false, error: scopeResult.error },
          { status: scopeResult.status }
        ),
      };
    }

    const organizationId = scopeResult.scope.orgId;
    const siteId = scopeResult.scope.siteId;
    if (!organizationId || !siteId) {
      return {
        errorResponse: Response.json(
          {
            success: false,
            error:
              "Forbidden: verified organizationId and siteId are required for document management.",
          },
          { status: 403 }
        ),
      };
    }

    const coordinatorId = auth.user.userId || auth.user.email || "unknown-coordinator";
    return {
      db,
      coordinatorId,
      scope: {
        organizationId,
        siteId,
        isDemo: Boolean(auth.user.isDemo || scopeResult.scope.isDemo),
      },
    };
  } catch {
    return {
      errorResponse: Response.json(
        {
          success: false,
          error: "Persistent RAG knowledge base unavailable; failed closed.",
          status: "SERVICE_UNAVAILABLE",
        },
        { status: 503 }
      ),
    };
  }
}

export function mapRagManagementError(err: unknown): Response {
  if (err instanceof RagReadOnlyError || err instanceof RagScopeError) {
    return Response.json({ success: false, error: err.message }, { status: 403 });
  }
  if (err instanceof RagNotFoundError) {
    return Response.json({ success: false, error: err.message }, { status: 404 });
  }
  if (err instanceof RagVersionConflictError) {
    return Response.json({ success: false, error: err.message }, { status: 409 });
  }
  if (err instanceof RagTransactionRequiredError || err instanceof RagIngestionError) {
    return Response.json(
      {
        success: false,
        error: err.message,
        status: "SERVICE_UNAVAILABLE",
        ...(err instanceof RagIngestionError
          ? {
              rollbackSucceeded: err.rollbackSucceeded,
              potentiallyInconsistent: err.potentiallyInconsistent,
              phase: err.phase,
            }
          : {}),
      },
      { status: 503 }
    );
  }
  if (err instanceof Error && /required|missing|sections/i.test(err.message)) {
    return Response.json({ success: false, error: err.message }, { status: 400 });
  }
  return Response.json(
    {
      success: false,
      error: "Unexpected error processing RAG document management request.",
    },
    { status: 500 }
  );
}
