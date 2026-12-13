import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { signJWT, JWT_SECRET } from "../lib/auth.ts";
import { getPersistentDb } from "../lib/mongodb.ts";
import { POST } from "../app/api/rag/query/route.ts";
import { formatGenerationModeLabel } from "../lib/rag-ui.ts";

const SYNTHETIC_API_KEY = "test-rag-synthetic-key";

async function seedCoordinator(doc) {
  const db = await getPersistentDb();
  await db.collection("coordinators").deleteMany({ coordinatorId: doc.coordinatorId });
  await db.collection("coordinators").insertOne(doc);
}

async function createCoordinatorCookie(overrides = {}) {
  const payload = {
    userId: overrides.userId || "coord-test-01",
    role: "coordinator",
    email: overrides.email || "coord@org-a.test",
    organizationId: overrides.organizationId ?? "ORG-A",
    orgId: overrides.orgId ?? overrides.organizationId ?? "ORG-A",
    siteId: overrides.siteId ?? "SITE-1",
    ...(overrides.isDemo === true ? { isDemo: true } : {}),
  };
  if (overrides.persisted !== false) {
    await seedCoordinator({
      coordinatorId: payload.userId,
      email: payload.email,
      role: "coordinator",
      organizationId: overrides.dbOrgId !== undefined ? overrides.dbOrgId : payload.organizationId,
      orgId: overrides.dbOrgId !== undefined ? overrides.dbOrgId : payload.orgId,
      siteId: overrides.dbSiteId !== undefined ? overrides.dbSiteId : payload.siteId,
      ...(overrides.isDemo === true ? { isDemo: true } : {}),
    });
  }
  const token = await signJWT(payload, JWT_SECRET, 3600);
  return `raksha_token=${token}`;
}

async function createRoleCookie(role, userId) {
  const token = await signJWT(
    { userId, role, email: `${role}@example.test` },
    JWT_SECRET,
    3600
  );
  return `raksha_token=${token}`;
}

test("1. Unauthorized request to /api/rag/query returns 401", async () => {
  const req = new Request("http://localhost:3000/api/rag/query", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: "What is the pre-transfusion hemoglobin target?" }),
  });
  const res = await POST(req);
  assert.equal(res.status, 401);
  const data = await res.json();
  assert.equal(data.success, false);
});

test("2. Non-coordinator requests (donor and patient) return 403 Forbidden", async () => {
  for (const role of ["donor", "patient"]) {
    const cookie = await createRoleCookie(role, `${role}-test-01`);
    const req = new Request("http://localhost:3000/api/rag/query", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: JSON.stringify({ query: "What is the pre-transfusion hemoglobin target?" }),
    });
    const res = await POST(req);
    assert.equal(res.status, 403);
    const data = await res.json();
    assert.equal(data.success, false);
  }
});

test("3. Coordinator with missing persisted scope or unpersisted record returns 403", async () => {
  process.env.RAKSHAI_ML_API_KEY = SYNTHETIC_API_KEY;
  const unpersistedCookie = await createCoordinatorCookie({
    userId: "coord-unpersisted",
    email: "unpersisted@org-a.test",
    persisted: false,
  });
  const unpersistedRes = await POST(
    new Request("http://localhost:3000/api/rag/query", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: unpersistedCookie },
      body: JSON.stringify({ query: "Pre-transfusion hemoglobin target?" }),
    })
  );
  assert.equal(unpersistedRes.status, 403);

  const missingScopeCookie = await createCoordinatorCookie({
    userId: "coord-no-org",
    email: "noorg@org-a.test",
    organizationId: "",
    orgId: "",
    siteId: "",
    dbOrgId: null,
    dbSiteId: null,
  });
  const missingScopeRes = await POST(
    new Request("http://localhost:3000/api/rag/query", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: missingScopeCookie },
      body: JSON.stringify({
        query: "Pre-transfusion hemoglobin target?",
        organizationId: "ORG-SPOOFED",
        siteId: "SITE-SPOOFED",
      }),
    })
  );
  assert.equal(missingScopeRes.status, 403);

  // JWT claims ORG-A/SITE-1, but persisted DB doc omits orgId -> must reject 403 (no JWT fallback)
  const jwtOnlyOrgCookie = await createCoordinatorCookie({
    userId: "coord-jwt-only-org",
    email: "jwtonly@org-a.test",
    organizationId: "ORG-A",
    orgId: "ORG-A",
    siteId: "SITE-1",
    dbOrgId: null,
    dbSiteId: "SITE-1",
  });
  const jwtOnlyOrgRes = await POST(
    new Request("http://localhost:3000/api/rag/query", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: jwtOnlyOrgCookie },
      body: JSON.stringify({ query: "Pre-transfusion hemoglobin target?" }),
    })
  );
  assert.equal(jwtOnlyOrgRes.status, 403);

  // JWT org disagrees with persisted DB org -> must reject 403
  const mismatchedOrgCookie = await createCoordinatorCookie({
    userId: "coord-mismatch-org",
    email: "mismatch@org-a.test",
    organizationId: "ORG-A",
    orgId: "ORG-A",
    siteId: "SITE-1",
    dbOrgId: "ORG-B",
    dbSiteId: "SITE-1",
  });
  const mismatchedOrgRes = await POST(
    new Request("http://localhost:3000/api/rag/query", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: mismatchedOrgCookie },
      body: JSON.stringify({ query: "Pre-transfusion hemoglobin target?" }),
    })
  );
  assert.equal(mismatchedOrgRes.status, 403);
});

test("4. Missing server ML API key fails closed with 503", async () => {
  const origKey = process.env.RAKSHAI_ML_API_KEY;
  delete process.env.RAKSHAI_ML_API_KEY;

  try {
    const cookie = await createCoordinatorCookie();
    const req = new Request("http://localhost:3000/api/rag/query", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: JSON.stringify({ query: "What is the pre-transfusion hemoglobin target?" }),
    });
    const res = await POST(req);
    assert.equal(res.status, 503);
    const data = await res.json();
    assert.equal(data.status, "SERVICE_UNAVAILABLE");
  } finally {
    process.env.RAKSHAI_ML_API_KEY = origKey;
  }
});

test("5. Empty query string returns 400 Bad Request", async () => {
  process.env.RAKSHAI_ML_API_KEY = SYNTHETIC_API_KEY;
  const cookie = await createCoordinatorCookie();
  const req = new Request("http://localhost:3000/api/rag/query", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: cookie,
    },
    body: JSON.stringify({ query: "   " }),
  });
  const res = await POST(req);
  assert.equal(res.status, 400);
  const data = await res.json();
  assert.equal(data.success, false);
});

test("6. Forwards verified persisted scope and ignores spoofed client body scope", async () => {
  process.env.RAKSHAI_ML_API_KEY = SYNTHETIC_API_KEY;
  process.env.RAKSHAI_BACKEND_URL = "http://mock-fastapi:8000";

  const origFetch = globalThis.fetch;
  let capturedBody = null;
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "http://mock-fastapi:8000/rag/query");
    assert.equal(options.headers["X-API-Key"], SYNTHETIC_API_KEY);
    capturedBody = JSON.parse(options.body);

    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        status: "ANSWERED_GROUNDED",
        answer: "According to IAP guidelines, target Hb is 9.5-10.5 g/dL.",
        citations: [
          {
            document_title: "Clinical Practice Guidelines for Transfusion Management of Beta-Thalassemia Major",
            issuing_organization: "IAP",
            version: "2.1",
            publication_date: "2021-08-10",
            section: "SEC-2.1",
            page: 14,
            relevance_score: 0.85,
          },
        ],
        retrieved_chunks_count: 1,
        disclaimer: "DISCLAIMER: Decision support only.",
      }),
    };
  };

  try {
    const cookie = await createCoordinatorCookie({
      userId: "coord-org-a",
      email: "coord@org-a.test",
      organizationId: "ORG-A",
      siteId: "SITE-1",
    });
    const req = new Request("http://localhost:3000/api/rag/query", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: JSON.stringify({
        query: "What is the pre-transfusion hemoglobin target?",
        organizationId: "ORG-ATTACKER",
        siteId: "SITE-ATTACKER",
        isDemo: true,
      }),
    });
    const res = await POST(req);
    assert.equal(res.status, 200);
    assert.equal(capturedBody.organization_id, "ORG-A");
    assert.equal(capturedBody.site_id, "SITE-1");
    assert.equal(capturedBody.is_demo, false);
    const data = await res.json();
    assert.equal(data.status, "ANSWERED_GROUNDED");
    assert.equal(data.citations.length, 1);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("7. Demo coordinator forwards verified is_demo=true scope", async () => {
  process.env.RAKSHAI_ML_API_KEY = SYNTHETIC_API_KEY;
  process.env.RAKSHAI_BACKEND_URL = "http://mock-fastapi:8000";
  const prevDemo = process.env.ENABLE_DEMO_MODE;
  process.env.ENABLE_DEMO_MODE = "true";

  const origFetch = globalThis.fetch;
  let capturedBody = null;
  globalThis.fetch = async (url, options) => {
    capturedBody = JSON.parse(options.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        status: "ABSTAINED_NO_CONTEXT",
        answer: "Abstained",
        citations: [],
        retrieved_chunks_count: 0,
        disclaimer: "DISCLAIMER: Decision support only.",
      }),
    };
  };

  try {
    const cookie = await createCoordinatorCookie({
      userId: "COORD-DEMO-01",
      email: "demo.coordinator@demo.rakshai.local",
      organizationId: "ORG-DEMO-LOCAL",
      siteId: "SITE-DEMO-01",
      isDemo: true,
    });
    const res = await POST(
      new Request("http://localhost:3000/api/rag/query", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          query: "Demo SOP escalation?",
          isDemo: false,
          organizationId: "ORG-REAL",
        }),
      })
    );
    assert.equal(res.status, 200);
    assert.equal(capturedBody.organization_id, "ORG-DEMO-LOCAL");
    assert.equal(capturedBody.site_id, "SITE-DEMO-01");
    assert.equal(capturedBody.is_demo, true);
  } finally {
    globalThis.fetch = origFetch;
    if (prevDemo === undefined) delete process.env.ENABLE_DEMO_MODE;
    else process.env.ENABLE_DEMO_MODE = prevDemo;
  }
});

test("8. Upstream FastAPI timeout returns 504 Gateway Timeout", async () => {
  process.env.RAKSHAI_ML_API_KEY = SYNTHETIC_API_KEY;
  process.env.RAKSHAI_BACKEND_URL = "http://mock-fastapi:8000";

  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    const error = new Error("The operation was aborted");
    error.name = "AbortError";
    throw error;
  };

  try {
    const cookie = await createCoordinatorCookie();
    const req = new Request("http://localhost:3000/api/rag/query", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: JSON.stringify({ query: "What is the pre-transfusion hemoglobin target?" }),
    });
    const res = await POST(req);
    assert.equal(res.status, 504);
    const data = await res.json();
    assert.equal(data.status, "GATEWAY_TIMEOUT");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("9. GuidelinesAssistant generation_mode UI labels map accurately without hardcoded Bedrock badge", () => {
  assert.equal(
    formatGenerationModeLabel({ status: "ANSWERED_GROUNDED", generation_mode: "LOCAL_GROUNDED_SYNTHESIS" }),
    "Grounded Excerpt"
  );
  assert.equal(
    formatGenerationModeLabel({ status: "ANSWERED_GROUNDED", generation_mode: "AWS_BEDROCK_GENERATION" }),
    "AWS Bedrock"
  );
  assert.equal(
    formatGenerationModeLabel({ status: "ABSTAINED_NO_CONTEXT", generation_mode: "ABSTAINED" }),
    "No Supporting Evidence"
  );
  assert.equal(formatGenerationModeLabel(null), "BM25 Grounded");

  const componentSrc = fs.readFileSync(
    path.join(process.cwd(), "components/raksha/console/guidelines-assistant.tsx"),
    "utf8"
  );
  assert.equal(componentSrc.includes("AWS Bedrock Grounded"), false);
  assert.equal(componentSrc.includes("formatGenerationModeLabel"), true);
});
