import fs from "node:fs";
import path from "node:path";
import { MongoClient } from "mongodb";
import { selectMongoDatabase } from "../../lib/mongodb.ts";
import { assertIsolatedDemoDatabaseTarget, DEMO_ORG_ID, DEMO_SITE_ID } from "../../lib/demo/seed.ts";
import { ingestRagDocument, parseMarkdownDocument } from "../../lib/rag/knowledge-base.ts";

export async function migrateSharedGuidelinesFromJson(db, options = {}) {
  const corpusPath =
    options.corpusPath ||
    path.join(process.cwd(), "backend/guidelines/clinical_guidelines_corpus.json");
  const raw = fs.readFileSync(corpusPath, "utf8");
  const docs = JSON.parse(raw);
  const results = [];

  for (const doc of docs) {
    const res = await ingestRagDocument(db, {
      documentId: doc.document_id,
      organizationId: null,
      siteId: null,
      visibility: "shared_guideline",
      title: doc.title,
      issuingOrganization: doc.issuing_organization,
      category: doc.category || "Clinical Guideline",
      version: doc.version || "1.0",
      publicationDate: doc.publication_date || null,
      effectiveDate: doc.effective_date || null,
      isDemo: Boolean(doc.is_demo),
      isSynthetic: false,
      sourceReference: `backend/guidelines/docs/${doc.document_id}.md`,
      sourceType: "guideline_json_migration",
      licenseOrPermissionStatus: "public_guideline_reference_unverified_license",
      uploadedBy: options.uploadedBy || "system-migration",
      sections: (doc.sections || []).map((s) => ({
        sectionId: s.section_id,
        sectionTitle: s.section_title,
        page: s.page ?? null,
        content: s.content,
        keywords: s.keywords || [],
      })),
    });
    results.push(res);
  }
  return results;
}

export async function ingestDemoOrganizationSops(db, options = {}) {
  const sopsDir =
    options.sopsDir || path.join(process.cwd(), "backend/guidelines/demo_sops");
  const files = fs
    .readdirSync(sopsDir)
    .filter((f) => f.endsWith(".md"))
    .sort();

  const results = [];
  for (const file of files) {
    const docId = file.replace(/\.md$/i, "");
    const md = fs.readFileSync(path.join(sopsDir, file), "utf8");
    const parsed = parseMarkdownDocument(md, {
      documentId: docId,
      organizationId: DEMO_ORG_ID,
      siteId: DEMO_SITE_ID,
      visibility: "org_policy",
      isDemo: true,
      isSynthetic: true,
      sourceReference: `backend/guidelines/demo_sops/${file}`,
      licenseOrPermissionStatus: "synthetic_academic_demo",
      uploadedBy: options.uploadedBy || "demo-kb-seeder",
    });
    const res = await ingestRagDocument(db, parsed);
    results.push(res);
  }
  return results;
}

async function main() {
  const includeDemo = process.argv.includes("--include-demo");
  const uri = process.env.MONGODB_URI?.trim();
  const dbName = process.env.MONGODB_DB_NAME?.trim();

  if (includeDemo) {
    assertIsolatedDemoDatabaseTarget({ uri, databaseName: dbName });
  } else if (!uri) {
    throw new Error("MONGODB_URI must be configured.");
  }

  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000 });
  await client.connect();
  try {
    const db = selectMongoDatabase(client, { uri, databaseName: dbName });
    const sharedResults = await migrateSharedGuidelinesFromJson(db);
    const demoResults = includeDemo ? await ingestDemoOrganizationSops(db) : [];
    console.log(
      JSON.stringify({
        success: true,
        databaseName: db.databaseName,
        sharedGuidelines: sharedResults,
        demoSops: demoResults,
      })
    );
  } finally {
    await client.close();
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isDirectRun) {
  main().catch((err) => {
    console.error("RAG KB ingestion failed:", err?.message || err);
    process.exit(1);
  });
}
