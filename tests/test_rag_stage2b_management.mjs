import test from "node:test";
import assert from "node:assert/strict";
import { getPersistentDb } from "../lib/mongodb.ts";
import { signJWT, JWT_SECRET } from "../lib/auth.ts";
import { GET as listDocsGet, POST as createDocPost } from "../app/api/rag/documents/route.ts";
import { GET as getDocDetail, PUT as updateDraftPut } from "../app/api/rag/documents/[documentId]/route.ts";
import { POST as createVersionPost } from "../app/api/rag/documents/[documentId]/versions/route.ts";
import { POST as publishDocPost } from "../app/api/rag/documents/[documentId]/publish/route.ts";
import { POST as archiveDocPost } from "../app/api/rag/documents/[documentId]/archive/route.ts";
import {
  ORG_RAG_AUDIT_LOGS_COLLECTION,
  ORG_RAG_CHUNKS_COLLECTION,
  ORG_RAG_DOCUMENTS_COLLECTION,
  RagIngestionError,
  RagTransactionRequiredError,
  executeDocumentManagementWrite,
  publishRagDocumentVersion,
  queryAuthorizedRagChunks,
} from "../lib/rag/knowledge-base.ts";
import { migrateSharedGuidelinesFromJson } from "../scripts/database/ingest-rag-kb.mjs";

async function setupCoordinatorsAndReset(db) {
  await db.collection(ORG_RAG_DOCUMENTS_COLLECTION).deleteMany({});
  await db.collection(ORG_RAG_CHUNKS_COLLECTION).deleteMany({});
  await db.collection(ORG_RAG_AUDIT_LOGS_COLLECTION).deleteMany({});
  await db.collection("coordinators").deleteMany({});

  await db.collection("coordinators").insertMany([
    {
      coordinatorId: "coord-org-a-s1",
      email: "coord.a1@org-a.test",
      role: "coordinator",
      organizationId: "ORG-A",
      orgId: "ORG-A",
      siteId: "SITE-1",
      isDemo: false,
    },
    {
      coordinatorId: "coord-org-a-s2",
      email: "coord.a2@org-a.test",
      role: "coordinator",
      organizationId: "ORG-A",
      orgId: "ORG-A",
      siteId: "SITE-2",
      isDemo: false,
    },
    {
      coordinatorId: "coord-org-b-s1",
      email: "coord.b1@org-b.test",
      role: "coordinator",
      organizationId: "ORG-B",
      orgId: "ORG-B",
      siteId: "SITE-1",
      isDemo: false,
    },
    {
      coordinatorId: "coord-demo",
      email: "coord.demo@demo.rakshai.local",
      role: "coordinator",
      organizationId: "ORG-DEMO-LOCAL",
      orgId: "ORG-DEMO-LOCAL",
      siteId: "SITE-DEMO-01",
      isDemo: true,
    },
  ]);

  const tokenA1 = await signJWT(
    { userId: "coord-org-a-s1", email: "coord.a1@org-a.test", role: "coordinator", organizationId: "ORG-A", siteId: "SITE-1" },
    JWT_SECRET,
    3600
  );
  const tokenA2 = await signJWT(
    { userId: "coord-org-a-s2", email: "coord.a2@org-a.test", role: "coordinator", organizationId: "ORG-A", siteId: "SITE-2" },
    JWT_SECRET,
    3600
  );
  const tokenB1 = await signJWT(
    { userId: "coord-org-b-s1", email: "coord.b1@org-b.test", role: "coordinator", organizationId: "ORG-B", siteId: "SITE-1" },
    JWT_SECRET,
    3600
  );
  const tokenDemo = await signJWT(
    { userId: "coord-demo", email: "coord.demo@demo.rakshai.local", role: "coordinator", organizationId: "ORG-DEMO-LOCAL", siteId: "SITE-DEMO-01", isDemo: true },
    JWT_SECRET,
    3600
  );
  const tokenDonor = await signJWT(
    { userId: "donor-1", email: "donor@test.local", role: "donor" },
    JWT_SECRET,
    3600
  );
  const tokenPatient = await signJWT(
    { userId: "pat-1", email: "pat@test.local", role: "patient" },
    JWT_SECRET,
    3600
  );

  return { tokenA1, tokenA2, tokenB1, tokenDemo, tokenDonor, tokenPatient };
}

test("1. Coordinator-only API access enforces 401/403 across endpoints", async () => {
  const db = await getPersistentDb();
  const { tokenDonor, tokenPatient } = await setupCoordinatorsAndReset(db);

  const unauthRes = await listDocsGet(new Request("http://localhost:3000/api/rag/documents"));
  assert.equal(unauthRes.status, 401);

  for (const tok of [tokenDonor, tokenPatient]) {
    const resList = await listDocsGet(
      new Request("http://localhost:3000/api/rag/documents", {
        headers: { Cookie: `raksha_token=${tok}` },
      })
    );
    assert.equal(resList.status, 403);

    const resCreate = await createDocPost(
      new Request("http://localhost:3000/api/rag/documents", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: `raksha_token=${tok}` },
        body: JSON.stringify({ documentId: "X", version: "1.0", markdownContent: "# X\n## S1: A\nB" }),
      })
    );
    assert.equal(resCreate.status, 403);
  }
});

test("2. Draft lifecycle, exclusion from retrieval, explicit publishing, versioning, archiving, and audit trail", async () => {
  const db = await getPersistentDb();
  const { tokenA1 } = await setupCoordinatorsAndReset(db);
  await migrateSharedGuidelinesFromJson(db);

  // Create draft (spoofed org/site/isDemo must be ignored)
  const createRes = await createDocPost(
    new Request("http://localhost:3000/api/rag/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `raksha_token=${tokenA1}` },
      body: JSON.stringify({
        documentId: "ORG-A-ESCALATION",
        title: "Org A Escalation SOP",
        category: "Escalation",
        version: "1.0",
        organizationId: "ORG-EVIL",
        siteId: "SITE-99",
        isDemo: true,
        sourceReference: "internal/org-a-escalation.md",
        effectiveDate: "2026-12-01",
        markdownContent:
          "# Org A Escalation SOP\n\n## SEC-1.1: Escalation Window\nEscalate unfulfilled requests within 4 hours.\n*Keywords: escalation, hours*",
      }),
    })
  );
  assert.equal(createRes.status, 201);
  const createJson = await createRes.json();
  assert.equal(createJson.scope.organizationId, "ORG-A");
  assert.equal(createJson.scope.siteId, "SITE-1");
  assert.equal(createJson.scope.isDemo, false);
  assert.equal(createJson.document.status, "draft");

  // Draft must NEVER be retrieved by RAG
  let ragChunks = await queryAuthorizedRagChunks(db, {
    organizationId: "ORG-A",
    siteId: "SITE-1",
    isDemo: false,
  });
  assert.equal(ragChunks.some((c) => c.document_id === "ORG-A-ESCALATION"), false);

  // Update draft in place
  const updateDraftRes = await updateDraftPut(
    new Request("http://localhost:3000/api/rag/documents/ORG-A-ESCALATION", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: `raksha_token=${tokenA1}` },
      body: JSON.stringify({
        version: "1.0",
        title: "Org A Escalation SOP",
        markdownContent:
          "# Org A Escalation SOP\n\n## SEC-1.1: Escalation Window\nEscalate unfulfilled requests within 2 hours.\n*Keywords: escalation, urgent*",
      }),
    }),
    { params: Promise.resolve({ documentId: "ORG-A-ESCALATION" }) }
  );
  assert.equal(updateDraftRes.status, 200);

  // Explicit publish
  const pubRes = await publishDocPost(
    new Request("http://localhost:3000/api/rag/documents/ORG-A-ESCALATION/publish", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `raksha_token=${tokenA1}` },
      body: JSON.stringify({ version: "1.0", expectedActiveVersion: null }),
    }),
    { params: Promise.resolve({ documentId: "ORG-A-ESCALATION" }) }
  );
  assert.equal(pubRes.status, 200);
  const pubJson = await pubRes.json();
  assert.equal(pubJson.published.status, "active");
  assert.equal(pubJson.published.publishedBy, "coord-org-a-s1");
  assert.ok(pubJson.published.publishedAt);

  // Now active v1.0 IS retrieved
  ragChunks = await queryAuthorizedRagChunks(db, {
    organizationId: "ORG-A",
    siteId: "SITE-1",
    isDemo: false,
  });
  const activeV1 = ragChunks.filter((c) => c.document_id === "ORG-A-ESCALATION");
  assert.equal(activeV1.length, 1);
  assert.match(activeV1[0].content, /2 hours/);

  // Editing an active version in place must fail (409)
  const editActiveRes = await updateDraftPut(
    new Request("http://localhost:3000/api/rag/documents/ORG-A-ESCALATION", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: `raksha_token=${tokenA1}` },
      body: JSON.stringify({
        version: "1.0",
        markdownContent: "# Org A Escalation SOP\n\n## SEC-1.1: Hack\nTampered",
      }),
    }),
    { params: Promise.resolve({ documentId: "ORG-A-ESCALATION" }) }
  );
  assert.equal(editActiveRes.status, 409);

  // Create new draft version 2.0 (v1.0 remains active until v2.0 is published)
  const v2Res = await createVersionPost(
    new Request("http://localhost:3000/api/rag/documents/ORG-A-ESCALATION/versions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `raksha_token=${tokenA1}` },
      body: JSON.stringify({
        version: "2.0",
        expectedLatestVersion: "1.0",
        markdownContent:
          "# Org A Escalation SOP\n\n## SEC-1.1: Escalation Window\nEscalate unfulfilled requests within 1 hour.\n*Keywords: escalation, critical*",
      }),
    }),
    { params: Promise.resolve({ documentId: "ORG-A-ESCALATION" }) }
  );
  assert.equal(v2Res.status, 201);

  ragChunks = await queryAuthorizedRagChunks(db, {
    organizationId: "ORG-A",
    siteId: "SITE-1",
    isDemo: false,
  });
  assert.equal(ragChunks.find((c) => c.document_id === "ORG-A-ESCALATION").version, "1.0");

  // Publish v2.0 -> supersedes v1.0
  const pubV2Res = await publishDocPost(
    new Request("http://localhost:3000/api/rag/documents/ORG-A-ESCALATION/publish", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `raksha_token=${tokenA1}` },
      body: JSON.stringify({ version: "2.0", expectedActiveVersion: "1.0" }),
    }),
    { params: Promise.resolve({ documentId: "ORG-A-ESCALATION" }) }
  );
  assert.equal(pubV2Res.status, 200);

  ragChunks = await queryAuthorizedRagChunks(db, {
    organizationId: "ORG-A",
    siteId: "SITE-1",
    isDemo: false,
  });
  const activeV2 = ragChunks.filter((c) => c.document_id === "ORG-A-ESCALATION");
  assert.equal(activeV2.length, 1);
  assert.equal(activeV2[0].version, "2.0");

  // Archive document -> excluded from retrieval, audit trail preserved
  const archRes = await archiveDocPost(
    new Request("http://localhost:3000/api/rag/documents/ORG-A-ESCALATION/archive", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `raksha_token=${tokenA1}` },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ documentId: "ORG-A-ESCALATION" }) }
  );
  assert.equal(archRes.status, 200);

  ragChunks = await queryAuthorizedRagChunks(db, {
    organizationId: "ORG-A",
    siteId: "SITE-1",
    isDemo: false,
  });
  assert.equal(ragChunks.some((c) => c.document_id === "ORG-A-ESCALATION"), false);

  // Verify detail & audit trail actions
  const detailRes = await getDocDetail(
    new Request("http://localhost:3000/api/rag/documents/ORG-A-ESCALATION", {
      headers: { Cookie: `raksha_token=${tokenA1}` },
    }),
    { params: Promise.resolve({ documentId: "ORG-A-ESCALATION" }) }
  );
  assert.equal(detailRes.status, 200);
  const detailJson = await detailRes.json();
  const actions = detailJson.auditLogs.map((l) => l.action);
  for (const expected of [
    "document_created",
    "draft_updated",
    "document_published",
    "version_created",
    "document_archived",
  ]) {
    assert.equal(actions.includes(expected), true);
  }
  assert.equal(detailJson.auditLogs.some((l) => "markdownContent" in l || "content" in l), false);
});

test("3. Cross-org, cross-site, demo/real isolation, and shared guideline read-only enforcement", async () => {
  const prevDemoMode = process.env.ENABLE_DEMO_MODE;
  process.env.ENABLE_DEMO_MODE = "true";
  try {
    const db = await getPersistentDb();
    const { tokenA1, tokenA2, tokenB1, tokenDemo } = await setupCoordinatorsAndReset(db);
    await migrateSharedGuidelinesFromJson(db);

    await createDocPost(
      new Request("http://localhost:3000/api/rag/documents", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: `raksha_token=${tokenA1}` },
        body: JSON.stringify({
          documentId: "SITE-1-ONLY-SOP",
          version: "1.0",
          markdownContent: "# Site 1 SOP\n\n## S1: Rule\nSite 1 secret policy.",
        }),
      })
    );

    // Cross-site (ORG-A SITE-2) and Cross-org (ORG-B) and Demo cannot see or mutate SITE-1-ONLY-SOP
    for (const tok of [tokenA2, tokenB1, tokenDemo]) {
      const detRes = await getDocDetail(
        new Request("http://localhost:3000/api/rag/documents/SITE-1-ONLY-SOP", {
          headers: { Cookie: `raksha_token=${tok}` },
        }),
        { params: Promise.resolve({ documentId: "SITE-1-ONLY-SOP" }) }
      );
      assert.equal(detRes.status, 404);

      const pubRes = await publishDocPost(
        new Request("http://localhost:3000/api/rag/documents/SITE-1-ONLY-SOP/publish", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: `raksha_token=${tok}` },
          body: JSON.stringify({ version: "1.0" }),
        }),
        { params: Promise.resolve({ documentId: "SITE-1-ONLY-SOP" }) }
      );
      assert.equal(pubRes.status, 404);
    }

    // Demo coordinator creates synthetic demo doc; real coordinator cannot see it
    const demoCreate = await createDocPost(
      new Request("http://localhost:3000/api/rag/documents", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: `raksha_token=${tokenDemo}` },
        body: JSON.stringify({
          documentId: "DEMO-ONLY-SOP",
          version: "1.0",
          markdownContent: "# Demo SOP\n\n## S1: Demo\nSynthetic demo procedure.",
        }),
      })
    );
    assert.equal(demoCreate.status, 201);

    const realList = await (
      await listDocsGet(
        new Request("http://localhost:3000/api/rag/documents", {
          headers: { Cookie: `raksha_token=${tokenA1}` },
        })
      )
    ).json();
    assert.equal(realList.documents.some((d) => d.documentId === "DEMO-ONLY-SOP"), false);

    // Shared clinical guidelines are read-only (403 on edit/publish/archive)
    const sharedEdit = await updateDraftPut(
      new Request("http://localhost:3000/api/rag/documents/NBTC-DGHS-BTS-2022", {
        method: "PUT",
        headers: { "Content-Type": "application/json", Cookie: `raksha_token=${tokenA1}` },
        body: JSON.stringify({
          version: "2022",
          markdownContent: "# Modified\n\n## S1: Bad\nNo",
        }),
      }),
      { params: Promise.resolve({ documentId: "NBTC-DGHS-BTS-2022" }) }
    );
    assert.equal(sharedEdit.status, 403);

    const sharedArch = await archiveDocPost(
      new Request("http://localhost:3000/api/rag/documents/NBTC-DGHS-BTS-2022/archive", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: `raksha_token=${tokenA1}` },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ documentId: "NBTC-DGHS-BTS-2022" }) }
    );
    assert.equal(sharedArch.status, 403);
  } finally {
    if (prevDemoMode === undefined) {
      delete process.env.ENABLE_DEMO_MODE;
    } else {
      process.env.ENABLE_DEMO_MODE = prevDemoMode;
    }
  }
});

test("4. Production transaction requirement, rollback on publish failure, and concurrent publish safety", async () => {
  const db = await getPersistentDb();
  const { tokenA1 } = await setupCoordinatorsAndReset(db);

  // Transaction enforcement rejects non-transactional DB when required (production mode)
  await assert.rejects(
    () => executeDocumentManagementWrite(db, async () => "ok", { requireTransaction: true }),
    RagTransactionRequiredError
  );

  // Setup active v1.0 and draft v2.0
  await createDocPost(
    new Request("http://localhost:3000/api/rag/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `raksha_token=${tokenA1}` },
      body: JSON.stringify({
        documentId: "CONC-PUB-SOP",
        version: "1.0",
        markdownContent: "# Conc Pub\n\n## S1: V1\nv1 content",
      }),
    })
  );
  await publishDocPost(
    new Request("http://localhost:3000/api/rag/documents/CONC-PUB-SOP/publish", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `raksha_token=${tokenA1}` },
      body: JSON.stringify({ version: "1.0" }),
    }),
    { params: Promise.resolve({ documentId: "CONC-PUB-SOP" }) }
  );
  await createVersionPost(
    new Request("http://localhost:3000/api/rag/documents/CONC-PUB-SOP/versions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `raksha_token=${tokenA1}` },
      body: JSON.stringify({
        version: "2.0",
        markdownContent: "# Conc Pub\n\n## S1: V2\nv2 content",
      }),
    }),
    { params: Promise.resolve({ documentId: "CONC-PUB-SOP" }) }
  );

  // Simulate publish cutover failure -> rolls back cleanly to v1.0 active, v2.0 draft
  const docsCol = db.collection(ORG_RAG_DOCUMENTS_COLLECTION);
  const origDocUpdateOne = docsCol.updateOne.bind(docsCol);
  let failOnce = true;
  docsCol.updateOne = async (filter, update, opts) => {
    if (failOnce && update?.$set?.status === "active" && update?.$set?.publishedBy) {
      failOnce = false;
      throw new Error("Simulated publish cutover failure");
    }
    return origDocUpdateOne(filter, update, opts);
  };
  try {
    await assert.rejects(
      () =>
        publishRagDocumentVersion(
          db,
          { organizationId: "ORG-A", siteId: "SITE-1", isDemo: false },
          "coord-org-a-s1",
          { documentId: "CONC-PUB-SOP", version: "2.0" }
        ),
      RagIngestionError
    );
  } finally {
    docsCol.updateOne = origDocUpdateOne;
  }

  let activeChunks = await queryAuthorizedRagChunks(db, {
    organizationId: "ORG-A",
    siteId: "SITE-1",
    isDemo: false,
  });
  assert.equal(activeChunks.length, 1);
  assert.equal(activeChunks[0].version, "1.0");

  // Concurrent publish attempts for v2.0 -> 1 succeeds (200), 1 fails cleanly (409)
  const [p1, p2] = await Promise.all([
    publishDocPost(
      new Request("http://localhost:3000/api/rag/documents/CONC-PUB-SOP/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: `raksha_token=${tokenA1}` },
        body: JSON.stringify({ version: "2.0", expectedActiveVersion: "1.0" }),
      }),
      { params: Promise.resolve({ documentId: "CONC-PUB-SOP" }) }
    ),
    publishDocPost(
      new Request("http://localhost:3000/api/rag/documents/CONC-PUB-SOP/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: `raksha_token=${tokenA1}` },
        body: JSON.stringify({ version: "2.0", expectedActiveVersion: "1.0" }),
      }),
      { params: Promise.resolve({ documentId: "CONC-PUB-SOP" }) }
    ),
  ]);
  assert.deepEqual([p1.status, p2.status].sort(), [200, 409]);
});
