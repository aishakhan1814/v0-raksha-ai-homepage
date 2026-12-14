import {
  getPersistentDb,
  supportsMongoTransactions,
} from "../../lib/mongodb.ts";
import {
  ORG_RAG_AUDIT_LOGS_COLLECTION,
  ORG_RAG_CHUNKS_COLLECTION,
  ORG_RAG_DOCUMENTS_COLLECTION,
} from "../../lib/rag/knowledge-base.ts";

const VALID_STATUSES = new Set(["draft", "staging", "active", "superseded", "archived"]);
const VALID_VISIBILITIES = new Set(["shared_guideline", "org_policy"]);

function isObsoleteUniqueDocIndex(idx) {
  if (!idx || !idx.unique || !idx.key || typeof idx.name !== "string") return false;
  const keys = Object.keys(idx.key);
  return (
    keys.length === 4 &&
    idx.key.documentId === 1 &&
    idx.key.version === 1 &&
    idx.key.organizationId === 1 &&
    idx.key.isDemo === 1
  );
}

export async function runPreflightChecks(db) {
  const existingCols = new Set(
    (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name)
  );

  const report = {
    databaseName: db.databaseName,
    collections: {
      [ORG_RAG_DOCUMENTS_COLLECTION]: existingCols.has(ORG_RAG_DOCUMENTS_COLLECTION),
      [ORG_RAG_CHUNKS_COLLECTION]: existingCols.has(ORG_RAG_CHUNKS_COLLECTION),
      [ORG_RAG_AUDIT_LOGS_COLLECTION]: existingCols.has(ORG_RAG_AUDIT_LOGS_COLLECTION),
    },
    counts: {
      [ORG_RAG_DOCUMENTS_COLLECTION]: 0,
      [ORG_RAG_CHUNKS_COLLECTION]: 0,
      [ORG_RAG_AUDIT_LOGS_COLLECTION]: 0,
    },
    conflicts: {
      duplicateDocIdentities: [],
      duplicateActiveScopes: [],
      duplicateChunkIds: [],
      orphanedChunks: [],
      missingScopeMetadata: [],
      invalidStatuses: [],
      obsoleteUniqueIndexes: [],
    },
    existingIndexes: {},
  };

  for (const name of [
    ORG_RAG_DOCUMENTS_COLLECTION,
    ORG_RAG_CHUNKS_COLLECTION,
    ORG_RAG_AUDIT_LOGS_COLLECTION,
  ]) {
    if (existingCols.has(name)) {
      const col = db.collection(name);
      report.counts[name] = await col.countDocuments();
      report.existingIndexes[name] = await col.indexes();
    } else {
      report.existingIndexes[name] = [];
    }
  }

  if (existingCols.has(ORG_RAG_DOCUMENTS_COLLECTION)) {
    const docsCol = db.collection(ORG_RAG_DOCUMENTS_COLLECTION);
    const docs = await docsCol
      .find(
        {},
        {
          projection: {
            documentId: 1,
            version: 1,
            visibility: 1,
            organizationId: 1,
            siteId: 1,
            isDemo: 1,
            status: 1,
          },
        }
      )
      .toArray();

    const identityCounts = new Map();
    const activeScopeCounts = new Map();
    const validDocKeys = new Set();

    for (const d of docs) {
      if (!VALID_STATUSES.has(d.status)) {
        report.conflicts.invalidStatuses.push({
          documentId: d.documentId,
          version: d.version,
          status: d.status,
        });
      }
      if (!VALID_VISIBILITIES.has(d.visibility)) {
        report.conflicts.missingScopeMetadata.push({
          documentId: d.documentId,
          reason: "invalid_visibility",
        });
      } else if (
        d.visibility === "org_policy" &&
        (typeof d.organizationId !== "string" || !d.organizationId.trim())
      ) {
        report.conflicts.missingScopeMetadata.push({
          documentId: d.documentId,
          reason: "org_policy_missing_organizationId",
        });
      }

      const idKey = JSON.stringify([
        d.documentId,
        d.version,
        d.visibility,
        d.organizationId ?? null,
        d.siteId ?? null,
        Boolean(d.isDemo),
      ]);
      validDocKeys.add(idKey);
      identityCounts.set(idKey, (identityCounts.get(idKey) || 0) + 1);

      if (d.status === "active") {
        const scopeKey = JSON.stringify([
          d.documentId,
          d.visibility,
          d.organizationId ?? null,
          d.siteId ?? null,
          Boolean(d.isDemo),
        ]);
        activeScopeCounts.set(scopeKey, (activeScopeCounts.get(scopeKey) || 0) + 1);
      }
    }

    for (const [k, count] of identityCounts.entries()) {
      if (count > 1) report.conflicts.duplicateDocIdentities.push({ key: k, count });
    }
    for (const [k, count] of activeScopeCounts.entries()) {
      if (count > 1) report.conflicts.duplicateActiveScopes.push({ key: k, count });
    }

    for (const idx of report.existingIndexes[ORG_RAG_DOCUMENTS_COLLECTION]) {
      if (isObsoleteUniqueDocIndex(idx)) {
        report.conflicts.obsoleteUniqueIndexes.push(idx.name);
      }
    }

    if (existingCols.has(ORG_RAG_CHUNKS_COLLECTION)) {
      const chunksCol = db.collection(ORG_RAG_CHUNKS_COLLECTION);
      const chunks = await chunksCol
        .find(
          {},
          {
            projection: {
              chunkId: 1,
              documentId: 1,
              documentVersion: 1,
              visibility: 1,
              organizationId: 1,
              siteId: 1,
              isDemo: 1,
            },
          }
        )
        .toArray();

      const chunkCounts = new Map();
      for (const ch of chunks) {
        chunkCounts.set(ch.chunkId, (chunkCounts.get(ch.chunkId) || 0) + 1);
        const parentKey = JSON.stringify([
          ch.documentId,
          ch.documentVersion,
          ch.visibility,
          ch.organizationId ?? null,
          ch.siteId ?? null,
          Boolean(ch.isDemo),
        ]);
        if (!validDocKeys.has(parentKey)) {
          report.conflicts.orphanedChunks.push({ chunkId: ch.chunkId, documentId: ch.documentId });
        }
      }
      for (const [chunkId, count] of chunkCounts.entries()) {
        if (count > 1) report.conflicts.duplicateChunkIds.push({ chunkId, count });
      }
    }
  }

  return report;
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const expectedDbArg = args.find((a) => a.startsWith("--expected-db="));
  const expectedDb = expectedDbArg ? expectedDbArg.split("=")[1] : "raksha";

  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error("MONGODB_URI environment variable is required.");
  }

  const db = await getPersistentDb();
  try {
    if (db.databaseName !== expectedDb) {
      throw new Error(
        `Aborted: connected database '${db.databaseName}' does not match expected '${expectedDb}'.`
      );
    }

    const txSupported = await supportsMongoTransactions();
    if (!txSupported) {
      throw new Error(
        `Aborted: target database '${db.databaseName}' does not support multi-document transactions.`
      );
    }

    const preflight = await runPreflightChecks(db);
    const hasBlockingConflicts =
      preflight.conflicts.duplicateDocIdentities.length > 0 ||
      preflight.conflicts.duplicateActiveScopes.length > 0 ||
      preflight.conflicts.duplicateChunkIds.length > 0 ||
      preflight.conflicts.orphanedChunks.length > 0 ||
      preflight.conflicts.missingScopeMetadata.length > 0 ||
      preflight.conflicts.invalidStatuses.length > 0;

    console.log(
      JSON.stringify(
        {
          mode: apply ? "APPLY" : "DRY_RUN",
          databaseName: preflight.databaseName,
          supportsMongoTransactions: txSupported,
          collections: preflight.collections,
          counts: preflight.counts,
          conflicts: preflight.conflicts,
          hasBlockingConflicts,
        },
        null,
        2
      )
    );

    if (hasBlockingConflicts) {
      throw new Error("Aborted: blocking data/index conflicts detected during preflight.");
    }

    if (!apply) {
      console.log("Dry-run complete. No collections, indexes, or documents were modified. Pass --apply to execute.");
      return;
    }

    // 1. Idempotently create required collections
    for (const name of [
      ORG_RAG_DOCUMENTS_COLLECTION,
      ORG_RAG_CHUNKS_COLLECTION,
      ORG_RAG_AUDIT_LOGS_COLLECTION,
    ]) {
      if (!preflight.collections[name]) {
        await db.createCollection(name);
      }
    }

    const docsCol = db.collection(ORG_RAG_DOCUMENTS_COLLECTION);
    const chunksCol = db.collection(ORG_RAG_CHUNKS_COLLECTION);
    const auditCol = db.collection(ORG_RAG_AUDIT_LOGS_COLLECTION);

    // 2. Create replacement & new indexes BEFORE dropping any obsolete index
    await Promise.all([
      docsCol.createIndex(
        { documentId: 1, version: 1, visibility: 1, organizationId: 1, siteId: 1, isDemo: 1 },
        { unique: true, name: "uniq_org_rag_document_version_scope" }
      ),
      docsCol.createIndex(
        { documentId: 1, visibility: 1, organizationId: 1, siteId: 1, isDemo: 1 },
        {
          unique: true,
          partialFilterExpression: { status: "active" },
          name: "uniq_active_org_rag_document_scope",
        }
      ),
      docsCol.createIndex(
        { visibility: 1, status: 1, isDemo: 1, organizationId: 1, siteId: 1 },
        { name: "idx_org_rag_documents_scope_status" }
      ),
      docsCol.createIndex({ documentId: 1, contentHash: 1 }, { name: "idx_org_rag_documents_hash" }),
      chunksCol.createIndex({ chunkId: 1 }, { unique: true, name: "uniq_org_rag_chunk_id" }),
      chunksCol.createIndex(
        { visibility: 1, status: 1, isDemo: 1, organizationId: 1, siteId: 1 },
        { name: "idx_org_rag_chunks_scope_status" }
      ),
      chunksCol.createIndex(
        { documentId: 1, documentVersion: 1, organizationId: 1, siteId: 1, isDemo: 1 },
        { name: "idx_org_rag_chunks_doc_version_scope" }
      ),
      auditCol.createIndex({ auditId: 1 }, { unique: true, name: "uniq_org_rag_audit_id" }),
      auditCol.createIndex(
        { documentId: 1, organizationId: 1, siteId: 1, isDemo: 1, timestamp: -1 },
        { name: "idx_org_rag_audit_doc_scope_time" }
      ),
    ]);

    // 3. Verify replacement unique indexes exist before dropping obsolete index
    const updatedDocIndexes = await docsCol.indexes();
    const hasVersionUnique = updatedDocIndexes.some(
      (i) => i.name === "uniq_org_rag_document_version_scope" && i.unique === true
    );
    const hasActiveUnique = updatedDocIndexes.some(
      (i) => i.name === "uniq_active_org_rag_document_scope" && i.unique === true
    );
    if (!hasVersionUnique || !hasActiveUnique) {
      throw new Error("Aborted obsolete index drop: replacement unique indexes could not be verified.");
    }

    for (const obsoleteName of preflight.conflicts.obsoleteUniqueIndexes) {
      await docsCol.dropIndex(obsoleteName);
    }

    console.log("Production RAG schema & index migration applied successfully.");
  } finally {
    if (typeof db?.client?.close === "function") {
      await db.client.close();
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error("Migration failed:", err.message);
    process.exit(1);
  });
}
