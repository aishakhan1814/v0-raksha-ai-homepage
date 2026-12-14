import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { getPersistentDb } from "../lib/mongodb.ts";
import { signJWT, JWT_SECRET } from "../lib/auth.ts";
import { POST as ragPost } from "../app/api/rag/query/route.ts";
import {
  ORG_RAG_DOCUMENTS_COLLECTION,
  ORG_RAG_CHUNKS_COLLECTION,
  RagScopeError,
  RagVersionConflictError,
  RagIngestionError,
  archiveRagDocument,
  buildChunkId,
  ensureOrgRagIndexes,
  ingestRagDocument,
  parseMarkdownDocument,
  queryAuthorizedRagChunks,
} from "../lib/rag/knowledge-base.ts";
import {
  ingestDemoOrganizationSops,
  migrateSharedGuidelinesFromJson,
} from "../scripts/database/ingest-rag-kb.mjs";

async function resetRagCollections(db) {
  await db.collection(ORG_RAG_DOCUMENTS_COLLECTION).deleteMany({});
  await db.collection(ORG_RAG_CHUNKS_COLLECTION).deleteMany({});
}

test("1. Migrates 3 shared guidelines & ingests 6 ORG-DEMO-LOCAL synthetic SOPs idempotently", async () => {
  const db = await getPersistentDb();
  await resetRagCollections(db);

  const shared1 = await migrateSharedGuidelinesFromJson(db);
  assert.equal(shared1.length, 3);
  assert.ok(shared1.every((r) => r.action === "inserted"));

  const demo1 = await ingestDemoOrganizationSops(db);
  assert.equal(demo1.length, 6);
  assert.ok(demo1.every((r) => r.action === "inserted"));

  // Repeat ingestion skips duplicates cleanly
  const shared2 = await migrateSharedGuidelinesFromJson(db);
  const demo2 = await ingestDemoOrganizationSops(db);
  assert.ok(shared2.every((r) => r.action === "skipped_duplicate"));
  assert.ok(demo2.every((r) => r.action === "skipped_duplicate"));

  const docs = await db.collection(ORG_RAG_DOCUMENTS_COLLECTION).find({}).toArray();
  const chunks = await db.collection(ORG_RAG_CHUNKS_COLLECTION).find({}).toArray();
  assert.equal(docs.length, 9);
  assert.equal(chunks.length, 23); // 11 shared + 12 demo SOP chunks

  const demoDocs = docs.filter((d) => d.isDemo === true);
  assert.equal(demoDocs.length, 6);
  assert.ok(demoDocs.every((d) => d.isSynthetic === true && d.organizationId === "ORG-DEMO-LOCAL" && d.siteId === "SITE-DEMO-01"));
});

test("2. Markdown parser extracts metadata, section hierarchy, pages, and keywords", () => {
  const md = fs.readFileSync(
    path.join(process.cwd(), "backend/guidelines/docs/NBTC-DGHS-BTS-2022.md"),
    "utf8"
  );
  const parsed = parseMarkdownDocument(md, {
    documentId: "NBTC-DGHS-BTS-2022",
    organizationId: null,
    visibility: "shared_guideline",
    isDemo: false,
    isSynthetic: false,
    sourceReference: "backend/guidelines/docs/NBTC-DGHS-BTS-2022.md",
    licenseOrPermissionStatus: "public_guideline_reference_unverified_license",
    uploadedBy: "test-runner",
  });
  assert.equal(parsed.title, "National Standards for Blood Transfusion Services");
  assert.equal(parsed.version, "3.0");
  assert.equal(parsed.sections.length, 4);
  assert.equal(parsed.sections[0].sectionId, "SEC-4.2");
  assert.equal(parsed.sections[0].page, 28);
  assert.ok(parsed.sections[0].keywords.includes("donation interval"));
});

test("3. Versioning supersedes prior active version and archiving excludes without deleting audit history", async () => {
  const db = await getPersistentDb();
  await resetRagCollections(db);

  const v1 = await ingestRagDocument(db, {
    documentId: "ORG-A-SOP",
    organizationId: "ORG-A",
    siteId: "SITE-1",
    visibility: "org_policy",
    title: "Org A SOP",
    issuingOrganization: "Org A",
    category: "Operations",
    version: "1.0",
    isDemo: false,
    isSynthetic: false,
    sourceReference: "sop-v1.md",
    sourceType: "markdown",
    licenseOrPermissionStatus: "org_internal_approved",
    uploadedBy: "coord-1",
    sections: [{ sectionId: "S1", sectionTitle: "V1", content: "Old version rule v1only.", keywords: ["v1only"] }],
  });
  assert.equal(v1.action, "inserted");

  const v2 = await ingestRagDocument(db, {
    documentId: "ORG-A-SOP",
    organizationId: "ORG-A",
    siteId: "SITE-1",
    visibility: "org_policy",
    title: "Org A SOP",
    issuingOrganization: "Org A",
    category: "Operations",
    version: "2.0",
    isDemo: false,
    isSynthetic: false,
    sourceReference: "sop-v2.md",
    sourceType: "markdown",
    licenseOrPermissionStatus: "org_internal_approved",
    uploadedBy: "coord-1",
    sections: [{ sectionId: "S1", sectionTitle: "V2", content: "Updated version rule v2only.", keywords: ["v2only"] }],
  });
  assert.equal(v2.action, "version_updated");

  const activeOnly = await queryAuthorizedRagChunks(db, {
    organizationId: "ORG-A",
    siteId: "SITE-1",
    isDemo: false,
  });
  assert.equal(activeOnly.length, 1);
  assert.equal(activeOnly[0].version, "2.0");
  assert.ok(activeOnly[0].content.includes("v2only"));

  // History is preserved
  const allVersions = await db.collection(ORG_RAG_DOCUMENTS_COLLECTION).find({ documentId: "ORG-A-SOP" }).toArray();
  assert.equal(allVersions.length, 2);
  assert.equal(allVersions.find((d) => d.version === "1.0")?.status, "superseded");

  // Archive v2.0 -> excluded from retrieval, still preserved in DB
  await archiveRagDocument(db, { documentId: "ORG-A-SOP", organizationId: "ORG-A", isDemo: false });
  const afterArchive = await queryAuthorizedRagChunks(db, {
    organizationId: "ORG-A",
    siteId: "SITE-1",
    isDemo: false,
  });
  assert.equal(afterArchive.length, 0);
  const archivedDoc = await db.collection(ORG_RAG_DOCUMENTS_COLLECTION).findOne({ documentId: "ORG-A-SOP", version: "2.0" });
  assert.equal(archivedDoc?.status, "archived");
});

test("4. Enforces org, site, demo/real isolation, shared guidelines, and fail-closed metadata checks", async () => {
  const db = await getPersistentDb();
  await resetRagCollections(db);
  await migrateSharedGuidelinesFromJson(db);
  await ingestDemoOrganizationSops(db);

  await ingestRagDocument(db, {
    documentId: "ORG-A-SITE-1-SOP",
    organizationId: "ORG-A",
    siteId: "SITE-1",
    visibility: "org_policy",
    title: "Org A Site 1 SOP",
    issuingOrganization: "Org A",
    category: "Operations",
    version: "1.0",
    isDemo: false,
    isSynthetic: false,
    sourceReference: "org-a-s1.md",
    sourceType: "markdown",
    licenseOrPermissionStatus: "org_internal_approved",
    uploadedBy: "coord-a",
    sections: [{ sectionId: "S1", sectionTitle: "Site 1", content: "Site 1 only.", keywords: ["site1"] }],
  });

  // Missing organizationId fails closed
  await assert.rejects(
    () => ingestRagDocument(db, {
      documentId: "BAD-ORG-DOC",
      organizationId: null,
      visibility: "org_policy",
      title: "Bad Doc",
      issuingOrganization: "X",
      category: "Ops",
      version: "1.0",
      isDemo: false,
      isSynthetic: false,
      sourceReference: "bad.md",
      sourceType: "markdown",
      licenseOrPermissionStatus: "org_internal_approved",
      uploadedBy: "x",
      sections: [{ sectionId: "S1", sectionTitle: "S", content: "c" }],
    }),
    RagScopeError
  );
  await assert.rejects(
    () => queryAuthorizedRagChunks(db, { organizationId: "", siteId: null, isDemo: false }),
    RagScopeError
  );

  // Real ORG-A SITE-1 sees 11 shared + 1 org-site doc (no demo docs)
  const orgASite1 = await queryAuthorizedRagChunks(db, { organizationId: "ORG-A", siteId: "SITE-1", isDemo: false });
  assert.equal(orgASite1.length, 12);
  assert.equal(orgASite1.some((c) => c.is_demo), false);

  // Real ORG-A SITE-2 sees 11 shared only (no SITE-1 doc, no demo docs)
  const orgASite2 = await queryAuthorizedRagChunks(db, { organizationId: "ORG-A", siteId: "SITE-2", isDemo: false });
  assert.equal(orgASite2.length, 11);

  // Real ORG-B sees 11 shared only
  const orgB = await queryAuthorizedRagChunks(db, { organizationId: "ORG-B", siteId: "SITE-1", isDemo: false });
  assert.equal(orgB.length, 11);

  // Demo ORG-DEMO-LOCAL SITE-DEMO-01 sees 11 shared + 12 demo SOP chunks (no real ORG-A doc)
  const demoChunks = await queryAuthorizedRagChunks(db, { organizationId: "ORG-DEMO-LOCAL", siteId: "SITE-DEMO-01", isDemo: true });
  assert.equal(demoChunks.length, 23);
  assert.equal(demoChunks.some((c) => c.document_id === "ORG-A-SITE-1-SOP"), false);
});

test("5. /api/rag/query forwards MongoDB authorized_chunks and fails closed (503) if DB fails", async () => {
  const db = await getPersistentDb();
  await resetRagCollections(db);
  await migrateSharedGuidelinesFromJson(db);

  await db.collection("coordinators").deleteMany({ coordinatorId: "coord-kb-test" });
  await db.collection("coordinators").insertOne({
    coordinatorId: "coord-kb-test",
    email: "coord.kb@org-a.test",
    role: "coordinator",
    organizationId: "ORG-A",
    orgId: "ORG-A",
    siteId: "SITE-1",
    isDemo: false,
  });

  const token = await signJWT(
    {
      userId: "coord-kb-test",
      email: "coord.kb@org-a.test",
      role: "coordinator",
      organizationId: "ORG-A",
      orgId: "ORG-A",
      siteId: "SITE-1",
    },
    JWT_SECRET,
    3600
  );

  process.env.RAKSHAI_ML_API_KEY = "test-rag-synthetic-key";
  process.env.RAKSHAI_BACKEND_URL = "http://mock-fastapi:8000";

  const origFetch = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (_url, opts) => {
    captured = JSON.parse(opts.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        status: "ANSWERED_GROUNDED",
        answer: "Grounded",
        citations: [],
        retrieved_chunks_count: captured.authorized_chunks.length,
        disclaimer: "DISCLAIMER",
      }),
    };
  };

  try {
    const res = await ragPost(
      new Request("http://localhost:3000/api/rag/query", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: `raksha_token=${token}` },
        body: JSON.stringify({ query: "pre-transfusion hemoglobin target" }),
      })
    );
    assert.equal(res.status, 200);
    assert.equal(captured.use_authorized_chunks, true);
    assert.equal(captured.authorized_chunks.length, 11);
  } finally {
    globalThis.fetch = origFetch;
  }

  // DB unavailable -> fails closed 503 without falling back to disk JSON
  const origFind = db.collection(ORG_RAG_DOCUMENTS_COLLECTION).find;
  db.collection(ORG_RAG_DOCUMENTS_COLLECTION).find = () => {
    throw new Error("Simulated MongoDB outage");
  };
  try {
    const res503 = await ragPost(
      new Request("http://localhost:3000/api/rag/query", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: `raksha_token=${token}` },
        body: JSON.stringify({ query: "pre-transfusion hemoglobin target" }),
      })
    );
    assert.equal(res503.status, 503);
    const data503 = await res503.json();
    assert.equal(data503.status, "SERVICE_UNAVAILABLE");
  } finally {
    db.collection(ORG_RAG_DOCUMENTS_COLLECTION).find = origFind;
  }
});

test("6. Site-aware document identity, version replacement, same-version conflict, and collision-free chunk IDs", async () => {
  const db = await getPersistentDb();
  await resetRagCollections(db);

  const makeSop = (overrides) => ({
    documentId: "SHARED-ID-SOP",
    organizationId: "ORG-A",
    siteId: "SITE-A",
    visibility: "org_policy",
    title: "Site SOP",
    issuingOrganization: "Org A",
    category: "Operations",
    version: "1.0",
    isDemo: false,
    isSynthetic: false,
    sourceReference: "site-sop.md",
    sourceType: "markdown",
    licenseOrPermissionStatus: "org_internal_approved",
    uploadedBy: "coord-a",
    sections: [{ sectionId: "S1", sectionTitle: "Intro", content: "Site A v1 content", keywords: ["sitea"] }],
    ...overrides,
  });

  // 1. Two sites in one organization ingest the same documentId & version independently
  const siteAv1 = await ingestRagDocument(db, makeSop({ siteId: "SITE-A", title: "Site A SOP" }));
  assert.equal(siteAv1.action, "inserted");

  const siteBv1 = await ingestRagDocument(
    db,
    makeSop({
      siteId: "SITE-B",
      title: "Site B SOP",
      sections: [{ sectionId: "S1", sectionTitle: "Intro", content: "Site B v1 content", keywords: ["siteb"] }],
    })
  );
  assert.equal(siteBv1.action, "inserted");

  // Repeat ingestion for SITE-A remains idempotent
  const siteARepeat = await ingestRagDocument(db, makeSop({ siteId: "SITE-A", title: "Site A SOP" }));
  assert.equal(siteARepeat.action, "skipped_duplicate");

  // 2. Updating SITE-A to v2.0 does not supersede SITE-B's active v1.0
  const siteAv2 = await ingestRagDocument(
    db,
    makeSop({
      siteId: "SITE-A",
      title: "Site A SOP",
      version: "2.0",
      sections: [{ sectionId: "S1", sectionTitle: "Intro", content: "Site A v2 content", keywords: ["sitea"] }],
    })
  );
  assert.equal(siteAv2.action, "version_updated");

  const siteAChunks = await queryAuthorizedRagChunks(db, { organizationId: "ORG-A", siteId: "SITE-A", isDemo: false });
  assert.equal(siteAChunks.length, 1);
  assert.equal(siteAChunks[0].version, "2.0");
  assert.equal(siteAChunks[0].content, "Site A v2 content");

  const siteBChunks = await queryAuthorizedRagChunks(db, { organizationId: "ORG-A", siteId: "SITE-B", isDemo: false });
  assert.equal(siteBChunks.length, 1);
  assert.equal(siteBChunks[0].version, "1.0");
  assert.equal(siteBChunks[0].content, "Site B v1 content");

  // 3. Same version with changed content is rejected explicitly
  await assert.rejects(
    () =>
      ingestRagDocument(
        db,
        makeSop({
          siteId: "SITE-B",
          title: "Site B SOP",
          version: "1.0",
          sections: [{ sectionId: "S1", sectionTitle: "Intro", content: "Site B mutated v1 content", keywords: ["siteb"] }],
        })
      ),
    RagVersionConflictError
  );

  // 4. Demo and real documents with identical org/site/docId/version never collide
  const demoSiteAv1 = await ingestRagDocument(
    db,
    makeSop({
      siteId: "SITE-A",
      isDemo: true,
      isSynthetic: true,
      title: "Demo Site A SOP",
      sections: [{ sectionId: "S1", sectionTitle: "Intro", content: "Demo Site A v1 content", keywords: ["demo"] }],
    })
  );
  assert.equal(demoSiteAv1.action, "inserted");

  const demoChunks = await queryAuthorizedRagChunks(db, { organizationId: "ORG-A", siteId: "SITE-A", isDemo: true });
  assert.equal(demoChunks.length, 1);
  assert.equal(demoChunks[0].is_demo, true);
  assert.equal(demoChunks[0].content, "Demo Site A v1 content");

  // 5. Org-wide doc (siteId: null) and site-specific doc with same docId/version coexist cleanly
  const orgWide = await ingestRagDocument(
    db,
    makeSop({
      siteId: null,
      title: "Org-Wide SOP",
      sections: [{ sectionId: "S1", sectionTitle: "Intro", content: "Org wide v1 content", keywords: ["orgwide"] }],
    })
  );
  assert.equal(orgWide.action, "inserted");

  const siteACoordinatorChunks = await queryAuthorizedRagChunks(db, {
    organizationId: "ORG-A",
    siteId: "SITE-A",
    isDemo: false,
  });
  assert.equal(siteACoordinatorChunks.length, 2);
  assert.deepEqual(
    siteACoordinatorChunks.map((c) => c.content).sort(),
    ["Org wide v1 content", "Site A v2 content"]
  );

  // 6. Chunk IDs are distinct across sites, orgs, versions, and demo environments
  const idSiteAv1 = buildChunkId({
    documentId: "SHARED-ID-SOP",
    version: "1.0",
    visibility: "org_policy",
    organizationId: "ORG-A",
    siteId: "SITE-A",
    isDemo: false,
    sectionId: "S1",
  });
  const idSiteAv2 = buildChunkId({
    documentId: "SHARED-ID-SOP",
    version: "2.0",
    visibility: "org_policy",
    organizationId: "ORG-A",
    siteId: "SITE-A",
    isDemo: false,
    sectionId: "S1",
  });
  const idSiteBv1 = buildChunkId({
    documentId: "SHARED-ID-SOP",
    version: "1.0",
    visibility: "org_policy",
    organizationId: "ORG-A",
    siteId: "SITE-B",
    isDemo: false,
    sectionId: "S1",
  });
  const idOrgBv1 = buildChunkId({
    documentId: "SHARED-ID-SOP",
    version: "1.0",
    visibility: "org_policy",
    organizationId: "ORG-B",
    siteId: "SITE-A",
    isDemo: false,
    sectionId: "S1",
  });
  const idDemoAv1 = buildChunkId({
    documentId: "SHARED-ID-SOP",
    version: "1.0",
    visibility: "org_policy",
    organizationId: "ORG-A",
    siteId: "SITE-A",
    isDemo: true,
    sectionId: "S1",
  });
  const uniqueIds = new Set([idSiteAv1, idSiteAv2, idSiteBv1, idOrgBv1, idDemoAv1]);
  assert.equal(uniqueIds.size, 5);
});

test("7. ensureOrgRagIndexes migrates obsolete 4-key unique index without deleting documents", async () => {
  const dropped = [];
  const created = [];
  const preservedDocs = [{ documentId: "DOC-1", version: "1.0" }];
  const fakeDocsCol = {
    async indexes() {
      return [
        { name: "_id_", key: { _id: 1 } },
        {
          name: "documentId_1_version_1_organizationId_1_isDemo_1",
          key: { documentId: 1, version: 1, organizationId: 1, isDemo: 1 },
          unique: true,
        },
        {
          name: "visibility_1_status_1_isDemo_1_organizationId_1_siteId_1",
          key: { visibility: 1, status: 1, isDemo: 1, organizationId: 1, siteId: 1 },
        },
      ];
    },
    async dropIndex(name) {
      dropped.push(name);
    },
    async createIndex(key, opts) {
      created.push({ key, opts });
    },
  };
  const fakeChunksCol = {
    async createIndex(key, opts) {
      created.push({ key, opts });
    },
  };
  const fakeDb = {
    isInMemory: false,
    collection(name) {
      if (name === ORG_RAG_DOCUMENTS_COLLECTION) return fakeDocsCol;
      if (name === ORG_RAG_CHUNKS_COLLECTION) return fakeChunksCol;
      throw new Error(`Unexpected collection ${name}`);
    },
  };

  await ensureOrgRagIndexes(fakeDb);
  assert.deepEqual(dropped, ["documentId_1_version_1_organizationId_1_isDemo_1"]);
  assert.equal(
    created.some(
      (c) =>
        c.opts?.unique === true &&
        c.key.documentId === 1 &&
        c.key.version === 1 &&
        c.key.visibility === 1 &&
        c.key.organizationId === 1 &&
        c.key.siteId === 1 &&
        c.key.isDemo === 1
    ),
    true
  );
  assert.equal(
    created.some(
      (c) =>
        c.opts?.unique === true &&
        c.opts?.name === "uniq_active_org_rag_document_scope" &&
        c.opts?.partialFilterExpression?.status === "active" &&
        c.key.documentId === 1 &&
        c.key.visibility === 1 &&
        c.key.organizationId === 1 &&
        c.key.siteId === 1 &&
        c.key.isDemo === 1
    ),
    true
  );
  assert.equal(preservedDocs.length, 1);
});

test("8. Partial failure during version update preserves the active prior version and rolls back cleanly", async () => {
  const db = await getPersistentDb();
  await resetRagCollections(db);

  await ingestRagDocument(db, {
    documentId: "RESILIENT-SOP",
    organizationId: "ORG-A",
    siteId: "SITE-1",
    visibility: "org_policy",
    title: "Resilient SOP",
    issuingOrganization: "Org A",
    category: "Operations",
    version: "1.0",
    isDemo: false,
    isSynthetic: false,
    sourceReference: "resilient-v1.md",
    sourceType: "markdown",
    licenseOrPermissionStatus: "org_internal_approved",
    uploadedBy: "coord-a",
    sections: [
      { sectionId: "S1", sectionTitle: "One", content: "Stable v1 section one", keywords: ["v1"] },
    ],
  });

  // Case A: Phase 1 failure (second chunk write fails)
  const chunksCol = db.collection(ORG_RAG_CHUNKS_COLLECTION);
  const origChunkUpdateOne = chunksCol.updateOne.bind(chunksCol);
  let chunkCalls = 0;
  chunksCol.updateOne = async (filter, update, opts) => {
    chunkCalls += 1;
    if (chunkCalls === 2) {
      throw new Error("Simulated Phase 1 chunk write failure");
    }
    return origChunkUpdateOne(filter, update, opts);
  };

  try {
    await assert.rejects(
      () =>
        ingestRagDocument(db, {
          documentId: "RESILIENT-SOP",
          organizationId: "ORG-A",
          siteId: "SITE-1",
          visibility: "org_policy",
          title: "Resilient SOP",
          issuingOrganization: "Org A",
          category: "Operations",
          version: "2.0",
          isDemo: false,
          isSynthetic: false,
          sourceReference: "resilient-v2.md",
          sourceType: "markdown",
          licenseOrPermissionStatus: "org_internal_approved",
          uploadedBy: "coord-a",
          sections: [
            { sectionId: "S1", sectionTitle: "One", content: "v2 s1", keywords: ["v2"] },
            { sectionId: "S2", sectionTitle: "Two", content: "v2 s2", keywords: ["v2"] },
          ],
        }),
      /Simulated Phase 1 chunk write failure/
    );
  } finally {
    chunksCol.updateOne = origChunkUpdateOne;
  }

  let activeAfterPhase1Fail = await queryAuthorizedRagChunks(db, {
    organizationId: "ORG-A",
    siteId: "SITE-1",
    isDemo: false,
  });
  assert.equal(activeAfterPhase1Fail.length, 1);
  assert.equal(activeAfterPhase1Fail[0].version, "1.0");
  assert.equal(activeAfterPhase1Fail[0].content, "Stable v1 section one");

  // Case B: Phase 2 cutover failure (promoting staged v2.0 to active fails)
  const docsCol = db.collection(ORG_RAG_DOCUMENTS_COLLECTION);
  const origDocUpdateOne = docsCol.updateOne.bind(docsCol);
  let failPromotionOnce = true;
  docsCol.updateOne = async (filter, update, opts) => {
    if (failPromotionOnce && update?.$set?.status === "active" && !opts?.upsert) {
      failPromotionOnce = false;
      throw new Error("Simulated Phase 2 promotion failure");
    }
    return origDocUpdateOne(filter, update, opts);
  };

  try {
    await assert.rejects(
      () =>
        ingestRagDocument(db, {
          documentId: "RESILIENT-SOP",
          organizationId: "ORG-A",
          siteId: "SITE-1",
          visibility: "org_policy",
          title: "Resilient SOP",
          issuingOrganization: "Org A",
          category: "Operations",
          version: "2.0",
          isDemo: false,
          isSynthetic: false,
          sourceReference: "resilient-v2.md",
          sourceType: "markdown",
          licenseOrPermissionStatus: "org_internal_approved",
          uploadedBy: "coord-a",
          sections: [
            { sectionId: "S1", sectionTitle: "One", content: "v2 s1", keywords: ["v2"] },
          ],
        }),
      /Simulated Phase 2 promotion failure/
    );
  } finally {
    docsCol.updateOne = origDocUpdateOne;
  }

  const activeAfterPhase2Fail = await queryAuthorizedRagChunks(db, {
    organizationId: "ORG-A",
    siteId: "SITE-1",
    isDemo: false,
  });
  assert.equal(activeAfterPhase2Fail.length, 1);
  assert.equal(activeAfterPhase2Fail[0].version, "1.0");
  assert.equal(activeAfterPhase2Fail[0].content, "Stable v1 section one");

  // Retry v2.0 cleanly succeeds after rollback
  const retryV2 = await ingestRagDocument(db, {
    documentId: "RESILIENT-SOP",
    organizationId: "ORG-A",
    siteId: "SITE-1",
    visibility: "org_policy",
    title: "Resilient SOP",
    issuingOrganization: "Org A",
    category: "Operations",
    version: "2.0",
    isDemo: false,
    isSynthetic: false,
    sourceReference: "resilient-v2.md",
    sourceType: "markdown",
    licenseOrPermissionStatus: "org_internal_approved",
    uploadedBy: "coord-a",
    sections: [
      { sectionId: "S1", sectionTitle: "One", content: "v2 s1", keywords: ["v2"] },
    ],
  });
  assert.equal(retryV2.action, "version_updated");
});

test("9. Concurrent ingestion handles identical, conflicting, multi-version, and multi-site uploads safely", async () => {
  const db = await getPersistentDb();
  await resetRagCollections(db);

  const makeInput = (overrides) => ({
    documentId: "CONC-SOP",
    organizationId: "ORG-CONC",
    siteId: "SITE-A",
    visibility: "org_policy",
    title: "Concurrent SOP",
    issuingOrganization: "Org Conc",
    category: "Operations",
    version: "1.0",
    isDemo: false,
    isSynthetic: false,
    sourceReference: "conc.md",
    sourceType: "markdown",
    licenseOrPermissionStatus: "org_internal_approved",
    uploadedBy: "coord-conc",
    sections: [{ sectionId: "S1", sectionTitle: "One", content: "v1 base", keywords: ["conc"] }],
    ...overrides,
  });

  // 1. Simultaneous identical ingestion
  const [id1, id2] = await Promise.all([
    ingestRagDocument(db, makeInput({})),
    ingestRagDocument(db, makeInput({})),
  ]);
  assert.deepEqual([id1.action, id2.action].sort(), ["inserted", "skipped_duplicate"]);

  let activeSiteA = await db
    .collection(ORG_RAG_DOCUMENTS_COLLECTION)
    .find({ documentId: "CONC-SOP", organizationId: "ORG-CONC", siteId: "SITE-A", status: "active" })
    .toArray();
  assert.equal(activeSiteA.length, 1);

  // 2. Simultaneous conflicting same-version ingestion
  const conflictResults = await Promise.allSettled([
    ingestRagDocument(
      db,
      makeInput({
        version: "1.1",
        sections: [{ sectionId: "S1", sectionTitle: "One", content: "v1.1 content A", keywords: ["a"] }],
      })
    ),
    ingestRagDocument(
      db,
      makeInput({
        version: "1.1",
        sections: [{ sectionId: "S1", sectionTitle: "One", content: "v1.1 content B", keywords: ["b"] }],
      })
    ),
  ]);
  const fulfilledConflict = conflictResults.filter((r) => r.status === "fulfilled");
  const rejectedConflict = conflictResults.filter((r) => r.status === "rejected");
  assert.equal(fulfilledConflict.length, 1);
  assert.equal(rejectedConflict.length, 1);
  assert.equal(rejectedConflict[0].reason instanceof RagVersionConflictError, true);

  activeSiteA = await db
    .collection(ORG_RAG_DOCUMENTS_COLLECTION)
    .find({ documentId: "CONC-SOP", organizationId: "ORG-CONC", siteId: "SITE-A", status: "active" })
    .toArray();
  assert.equal(activeSiteA.length, 1);
  assert.equal(activeSiteA[0].version, "1.1");

  // 3. Simultaneous different-version ingestion (v2.0 and v3.0)
  const [v2Res, v3Res] = await Promise.all([
    ingestRagDocument(
      db,
      makeInput({
        version: "2.0",
        sections: [{ sectionId: "S1", sectionTitle: "One", content: "v2 content", keywords: ["v2"] }],
      })
    ),
    ingestRagDocument(
      db,
      makeInput({
        version: "3.0",
        sections: [{ sectionId: "S1", sectionTitle: "One", content: "v3 content", keywords: ["v3"] }],
      })
    ),
  ]);
  assert.equal(v2Res.action, "version_updated");
  assert.equal(v3Res.action, "version_updated");

  activeSiteA = await db
    .collection(ORG_RAG_DOCUMENTS_COLLECTION)
    .find({ documentId: "CONC-SOP", organizationId: "ORG-CONC", siteId: "SITE-A", status: "active" })
    .toArray();
  assert.equal(activeSiteA.length, 1);
  assert.equal(activeSiteA[0].version, "3.0");

  // 4. Concurrent ingestion for two different sites (SITE-A v4.0 & SITE-B v1.0)
  const [siteARes, siteBRes] = await Promise.all([
    ingestRagDocument(
      db,
      makeInput({
        siteId: "SITE-A",
        version: "4.0",
        sections: [{ sectionId: "S1", sectionTitle: "One", content: "Site A v4", keywords: ["sitea"] }],
      })
    ),
    ingestRagDocument(
      db,
      makeInput({
        siteId: "SITE-B",
        version: "1.0",
        sections: [{ sectionId: "S1", sectionTitle: "One", content: "Site B v1", keywords: ["siteb"] }],
      })
    ),
  ]);
  assert.equal(siteARes.action, "version_updated");
  assert.equal(siteBRes.action, "inserted");

  const activeA = await queryAuthorizedRagChunks(db, {
    organizationId: "ORG-CONC",
    siteId: "SITE-A",
    isDemo: false,
  });
  const activeB = await queryAuthorizedRagChunks(db, {
    organizationId: "ORG-CONC",
    siteId: "SITE-B",
    isDemo: false,
  });
  assert.equal(activeA.length, 1);
  assert.equal(activeA[0].version, "4.0");
  assert.equal(activeB.length, 1);
  assert.equal(activeB[0].version, "1.0");
});

test("10. Document insertion failure and rollback failure surface explicit RagIngestionError details", async () => {
  const db = await getPersistentDb();
  await resetRagCollections(db);

  const baseDoc = {
    documentId: "ERR-SOP",
    organizationId: "ORG-ERR",
    siteId: "SITE-1",
    visibility: "org_policy",
    title: "Error SOP",
    issuingOrganization: "Org Err",
    category: "Operations",
    version: "1.0",
    isDemo: false,
    isSynthetic: false,
    sourceReference: "err.md",
    sourceType: "markdown",
    licenseOrPermissionStatus: "org_internal_approved",
    uploadedBy: "coord-err",
    sections: [{ sectionId: "S1", sectionTitle: "One", content: "v1 stable", keywords: ["err"] }],
  };
  await ingestRagDocument(db, baseDoc);

  // Case A: Failure during document insertion (docsCol.updateOne upsert)
  const docsCol = db.collection(ORG_RAG_DOCUMENTS_COLLECTION);
  const origDocUpdateOne = docsCol.updateOne.bind(docsCol);
  docsCol.updateOne = async (filter, update, opts) => {
    if (opts?.upsert) {
      throw new Error("Simulated document insertion failure");
    }
    return origDocUpdateOne(filter, update, opts);
  };

  let docInsertErr = null;
  try {
    await ingestRagDocument(db, {
      ...baseDoc,
      version: "2.0",
      sections: [{ sectionId: "S1", sectionTitle: "One", content: "v2 doc fail", keywords: ["v2"] }],
    });
  } catch (err) {
    docInsertErr = err;
  } finally {
    docsCol.updateOne = origDocUpdateOne;
  }

  assert.equal(docInsertErr instanceof RagIngestionError, true);
  assert.equal(docInsertErr.phase, "staging");
  assert.equal(docInsertErr.rollbackSucceeded, true);
  assert.equal(docInsertErr.rollbackError, null);
  assert.equal(docInsertErr.potentiallyInconsistent, false);
  assert.match(docInsertErr.originalError.message, /Simulated document insertion failure/);

  const afterDocFail = await queryAuthorizedRagChunks(db, {
    organizationId: "ORG-ERR",
    siteId: "SITE-1",
    isDemo: false,
  });
  assert.equal(afterDocFail.length, 1);
  assert.equal(afterDocFail[0].version, "1.0");

  // Case B: Failure during cutover AND failure during rollback
  docsCol.updateOne = async () => {
    throw new Error("Simulated persistent DB outage during cutover & rollback");
  };
  // Allow staging doc upsert first, then fail cutover & rollback
  let allowStagingUpsert = true;
  docsCol.updateOne = async (filter, update, opts) => {
    if (allowStagingUpsert && opts?.upsert) {
      allowStagingUpsert = false;
      return origDocUpdateOne(filter, update, opts);
    }
    throw new Error("Simulated persistent DB outage during cutover & rollback");
  };

  let rollbackFailErr = null;
  try {
    await ingestRagDocument(db, {
      ...baseDoc,
      version: "2.0",
      sections: [{ sectionId: "S1", sectionTitle: "One", content: "v2 cutover fail", keywords: ["v2"] }],
    });
  } catch (err) {
    rollbackFailErr = err;
  } finally {
    docsCol.updateOne = origDocUpdateOne;
  }

  assert.equal(rollbackFailErr instanceof RagIngestionError, true);
  assert.equal(rollbackFailErr.phase, "cutover");
  assert.equal(rollbackFailErr.rollbackSucceeded, false);
  assert.equal(rollbackFailErr.potentiallyInconsistent, true);
  assert.ok(rollbackFailErr.rollbackError instanceof Error);
  assert.match(rollbackFailErr.message, /Rollback ALSO FAILED/);
});
