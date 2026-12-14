import { authorizeCoordinator } from "../../../../lib/auth.ts";
import { verifyAndResolvePersistedStaffScope } from "../../../../lib/authorization/ownership.ts";
import { getPersistentDb } from "../../../../lib/mongodb.ts";
import { queryAuthorizedRagChunks } from "../../../../lib/rag/knowledge-base.ts";

export async function POST(request: Request) {
  // 1. Strictly authenticate requesting user as coordinator
  const auth = await authorizeCoordinator(request);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  // 2. Parse request payload (never trust client-supplied org/site/demo scope)
  let body: any = {};
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { success: false, error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  const { query, top_k = 3, min_score_threshold = 0.25 } = body || {};
  if (!query || typeof query !== "string" || !query.trim()) {
    return Response.json(
      { success: false, error: "Query parameter is required and cannot be empty." },
      { status: 400 }
    );
  }

  // 3. Verify and resolve persisted coordinator organization/site scope,
  //    then retrieve ONLY authorized active chunks from MongoDB (fail closed).
  let verifiedOrgId: string | null = null;
  let verifiedSiteId: string | null = null;
  let verifiedIsDemo = Boolean(auth.user.isDemo);
  let authorizedChunks: any[] = [];
  try {
    const db = await getPersistentDb();
    const scopeResult = await verifyAndResolvePersistedStaffScope(auth.user, db, {
      requirePersistedScope: true,
    });
    if ("error" in scopeResult) {
      return Response.json(
        { success: false, error: scopeResult.error },
        { status: scopeResult.status }
      );
    }
    verifiedOrgId = scopeResult.scope.orgId;
    verifiedSiteId = scopeResult.scope.siteId;
    verifiedIsDemo = Boolean(auth.user.isDemo || scopeResult.scope.isDemo);
    if (!verifiedOrgId) {
      return Response.json(
        {
          success: false,
          error: "Forbidden: verified organization scope is required for RAG queries.",
        },
        { status: 403 }
      );
    }
    authorizedChunks = await queryAuthorizedRagChunks(db, {
      organizationId: verifiedOrgId,
      siteId: verifiedSiteId,
      isDemo: verifiedIsDemo,
    });
  } catch {
    return Response.json(
      {
        success: false,
        error: "Persistent RAG knowledge base unavailable; retrieval failed closed.",
        status: "SERVICE_UNAVAILABLE",
      },
      { status: 503 }
    );
  }

  // 4. Check server-to-server backend API key configuration
  const backendUrl = process.env.RAKSHAI_BACKEND_URL || "http://127.0.0.1:8000";
  const apiKey = process.env.RAKSHAI_ML_API_KEY;

  if (!apiKey) {
    return Response.json(
      {
        success: false,
        error: "RAG service authentication not configured on server (RAKSHAI_ML_API_KEY missing).",
        status: "SERVICE_UNAVAILABLE",
      },
      { status: 503 }
    );
  }

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000); // 8s timeout

    const upstreamResponse = await fetch(`${backendUrl}/rag/query`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": apiKey,
      },
      body: JSON.stringify({
        query: query.trim(),
        top_k: Number(top_k),
        min_score_threshold: Number(min_score_threshold),
        organization_id: verifiedOrgId,
        site_id: verifiedSiteId,
        is_demo: verifiedIsDemo,
        use_authorized_chunks: true,
        authorized_chunks: authorizedChunks,
      }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!upstreamResponse.ok) {
      const errText = await upstreamResponse.text();
      return Response.json(
        {
          success: false,
          error: `Upstream RAG service responded with HTTP ${upstreamResponse.status}: ${errText}`,
          status: "UPSTREAM_ERROR",
        },
        { status: upstreamResponse.status === 401 ? 502 : upstreamResponse.status }
      );
    }

    const data = await upstreamResponse.json();
    return Response.json(data);
  } catch (err: any) {
    if (err.name === "AbortError") {
      return Response.json(
        {
          success: false,
          error: "Upstream RAG service timed out after 8000ms.",
          status: "GATEWAY_TIMEOUT",
        },
        { status: 504 }
      );
    }

    return Response.json(
      {
        success: false,
        error: `Could not connect to upstream RAG service: ${err.message}`,
        status: "SERVICE_UNAVAILABLE",
      },
      { status: 503 }
    );
  }
}
