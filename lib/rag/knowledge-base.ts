import crypto from "node:crypto";
import {
  runWithMongoTransactionIfSupported,
  supportsMongoTransactions,
} from "../mongodb.ts";

export const ORG_RAG_DOCUMENTS_COLLECTION = "org_rag_documents";
export const ORG_RAG_CHUNKS_COLLECTION = "org_rag_chunks";
export const ORG_RAG_AUDIT_LOGS_COLLECTION = "org_rag_audit_logs";

export type RagVisibility = "shared_guideline" | "org_policy";
export type RagDocumentStatus = "draft" | "staging" | "active" | "superseded" | "archived";
export type RagAuditAction =
  | "document_created"
  | "draft_updated"
  | "document_published"
  | "version_created"
  | "document_archived";

export interface OrgRagSectionInput {
  sectionId: string;
  sectionTitle: string;
  page?: number | null;
  content: string;
  keywords?: string[];
}

export interface OrgRagDocumentInput {
  documentId: string;
  organizationId: string | null;
  siteId?: string | null;
  visibility: RagVisibility;
  title: string;
  issuingOrganization: string;
  category: string;
  version: string;
  publicationDate?: string | null;
  effectiveDate?: string | null;
  isDemo: boolean;
  isSynthetic: boolean;
  sourceReference: string;
  sourceType: "markdown" | "guideline_json_migration";
  licenseOrPermissionStatus: string;
  uploadedBy: string;
  sections: OrgRagSectionInput[];
}

export interface AuthorizedRagChunkPayload {
  chunk_id: string;
  document_id: string;
  document_title: string;
  issuing_organization: string;
  version: string;
  publication_date: string;
  visibility: RagVisibility;
  status: RagDocumentStatus;
  organization_id: string | null;
  site_id: string | null;
  is_demo: boolean;
  section_id: string;
  section_title: string;
  page: number;
  content: string;
  keywords: string[];
  content_hash: string;
}

export class RagScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RagScopeError";
  }
}

export class RagVersionConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RagVersionConflictError";
  }
}

export class RagReadOnlyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RagReadOnlyError";
  }
}

export class RagNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RagNotFoundError";
  }
}

export class RagTransactionRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RagTransactionRequiredError";
  }
}

export class RagIngestionError extends Error {
  public readonly originalError: unknown;
  public readonly rollbackSucceeded: boolean;
  public readonly rollbackError: unknown | null;
  public readonly phase: "staging" | "cutover";
  public readonly documentId: string;
  public readonly version: string;
  public readonly potentiallyInconsistent: boolean;

  constructor(params: {
    message: string;
    originalError: unknown;
    rollbackSucceeded: boolean;
    rollbackError?: unknown | null;
    phase: "staging" | "cutover";
    documentId: string;
    version: string;
    potentiallyInconsistent: boolean;
  }) {
    super(params.message);
    this.name = "RagIngestionError";
    this.originalError = params.originalError;
    this.rollbackSucceeded = params.rollbackSucceeded;
    this.rollbackError = params.rollbackError ?? null;
    this.phase = params.phase;
    this.documentId = params.documentId;
    this.version = params.version;
    this.potentiallyInconsistent = params.potentiallyInconsistent;
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const logicalScopeLocks = new Map<string, Promise<unknown>>();

async function withScopeLock<T>(scopeKey: string, fn: () => Promise<T>): Promise<T> {
  const prev = logicalScopeLocks.get(scopeKey) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.catch(() => {}).then(() => gate);
  logicalScopeLocks.set(scopeKey, chained);

  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (logicalScopeLocks.get(scopeKey) === chained) {
      logicalScopeLocks.delete(scopeKey);
    }
  }
}

function buildLogicalDocumentScopeKey(doc: {
  documentId: string;
  visibility: string;
  organizationId: string | null;
  siteId: string | null;
  isDemo: boolean;
}): string {
  return JSON.stringify([
    doc.documentId,
    doc.visibility,
    doc.organizationId ?? null,
    doc.siteId ?? null,
    Boolean(doc.isDemo),
  ]);
}

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function buildDocumentScopeKey(doc: {
  documentId: string;
  version: string;
  visibility: string;
  organizationId: string | null;
  siteId: string | null;
  isDemo: boolean;
}): string {
  return JSON.stringify([
    doc.documentId,
    doc.version,
    doc.visibility,
    doc.organizationId ?? null,
    doc.siteId ?? null,
    Boolean(doc.isDemo),
  ]);
}

export function buildChunkId(params: {
  documentId: string;
  version: string;
  visibility: RagVisibility;
  organizationId: string | null;
  siteId: string | null;
  isDemo: boolean;
  sectionId: string;
}): string {
  const scopeHash = sha256Hex(
    JSON.stringify([
      params.documentId,
      params.version,
      params.visibility,
      params.organizationId ?? null,
      params.siteId ?? null,
      Boolean(params.isDemo),
      params.sectionId,
    ])
  ).slice(0, 16);
  return `${params.documentId}_v${params.version}_${params.sectionId}_${
    params.isDemo ? "demo" : "real"
  }_${scopeHash}`;
}

function normalizeNonEmpty(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Parses a structured Markdown policy/guideline file into document metadata
 * and section chunks. Supports RakshAI's guideline Markdown format:
 *   # Title
 *   **Issuing Organization:** ...
 *   **Version:** ...
 *   **Publication Date:** ... | **Effective Date:** ...
 *   **Category:** ...
 *   ## SEC-1.1: Section Title (Page 12)
 *   Section content...
 *   *Keywords: a, b, c*
 */
export function parseMarkdownDocument(
  markdown: string,
  overrides: Partial<Omit<OrgRagDocumentInput, "sections">> & {
    documentId: string;
    organizationId: string | null;
    visibility: RagVisibility;
    isDemo: boolean;
    isSynthetic: boolean;
    sourceReference: string;
    licenseOrPermissionStatus: string;
    uploadedBy: string;
  }
): OrgRagDocumentInput {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let title = overrides.title || "";
  let issuingOrganization = overrides.issuingOrganization || "";
  let version = overrides.version || "1.0";
  let publicationDate = overrides.publicationDate ?? null;
  let effectiveDate = overrides.effectiveDate ?? null;
  let category = overrides.category || "Operational SOP";

  const sections: OrgRagSectionInput[] = [];
  let currentSection: {
    sectionId: string;
    sectionTitle: string;
    page: number | null;
    bodyLines: string[];
    keywords: string[];
  } | null = null;

  const flushSection = () => {
    if (!currentSection) return;
    const content = currentSection.bodyLines
      .filter((l) => l.trim() !== "---")
      .join("\n")
      .trim();
    if (content) {
      sections.push({
        sectionId: currentSection.sectionId,
        sectionTitle: currentSection.sectionTitle,
        page: currentSection.page,
        content,
        keywords: currentSection.keywords,
      });
    }
    currentSection = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();

    if (!title && trimmed.startsWith("# ")) {
      title = trimmed.slice(2).trim();
      continue;
    }

    if (!currentSection) {
      const issMatch = trimmed.match(/^\*\*Issuing Organization:\*\*\s*(.+)$/i);
      if (issMatch && !overrides.issuingOrganization) {
        issuingOrganization = issMatch[1].trim();
        continue;
      }
      const verMatch = trimmed.match(/^\*\*Version:\*\*\s*(.+)$/i);
      if (verMatch && !overrides.version) {
        version = verMatch[1].trim();
        continue;
      }
      const catMatch = trimmed.match(/^\*\*Category:\*\*\s*(.+)$/i);
      if (catMatch && !overrides.category) {
        category = catMatch[1].trim();
        continue;
      }
      const pubMatch = trimmed.match(/\*\*Publication Date:\*\*\s*([^|]+)/i);
      if (pubMatch && overrides.publicationDate === undefined) {
        publicationDate = pubMatch[1].trim();
      }
      const effMatch = trimmed.match(/\*\*Effective Date:\*\*\s*([^|]+)/i);
      if (effMatch && overrides.effectiveDate === undefined) {
        effectiveDate = effMatch[1].trim();
      }
    }

    if (trimmed.startsWith("## ")) {
      flushSection();
      const heading = trimmed.slice(3).trim();
      const pageMatch = heading.match(/\(Page\s+(\d+)\)\s*$/i);
      const page = pageMatch ? Number.parseInt(pageMatch[1], 10) : null;
      const withoutPage = pageMatch
        ? heading.slice(0, pageMatch.index).trim()
        : heading;
      const colonIdx = withoutPage.indexOf(":");
      const sectionId =
        colonIdx > 0
          ? withoutPage.slice(0, colonIdx).trim()
          : `SEC-${sections.length + 1}`;
      const sectionTitle =
        colonIdx > 0 ? withoutPage.slice(colonIdx + 1).trim() : withoutPage;

      currentSection = {
        sectionId,
        sectionTitle,
        page,
        bodyLines: [],
        keywords: [],
      };
      continue;
    }

    if (currentSection) {
      const kwMatch = trimmed.match(/^\*Keywords:\s*(.+)\*$/i);
      if (kwMatch) {
        currentSection.keywords = kwMatch[1]
          .split(",")
          .map((k) => k.trim())
          .filter(Boolean);
        continue;
      }
      currentSection.bodyLines.push(line);
    }
  }

  flushSection();

  if (!title) {
    throw new Error(`Markdown document '${overrides.documentId}' is missing a top-level '# Title' heading.`);
  }
  if (sections.length === 0) {
    throw new Error(`Markdown document '${overrides.documentId}' has no '## ' sections.`);
  }

  return {
    documentId: overrides.documentId,
    organizationId: overrides.organizationId,
    siteId: overrides.siteId ?? null,
    visibility: overrides.visibility,
    title,
    issuingOrganization: issuingOrganization || "Unspecified Organization",
    category,
    version,
    publicationDate,
    effectiveDate,
    isDemo: overrides.isDemo,
    isSynthetic: overrides.isSynthetic,
    sourceReference: overrides.sourceReference,
    sourceType: "markdown",
    licenseOrPermissionStatus: overrides.licenseOrPermissionStatus,
    uploadedBy: overrides.uploadedBy,
    sections,
  };
}

async function markMatchingStatus(
  col: any,
  filter: Record<string, any>,
  setFields: Record<string, any>,
  idField: "_id" | "documentId" | "chunkId",
  session: any = null
): Promise<void> {
  const sessionOpt = session ? { session } : {};
  if (typeof col?.updateMany === "function") {
    await col.updateMany(filter, { $set: setFields }, sessionOpt);
    return;
  }
  const rows = await col.find(filter, sessionOpt).toArray();
  for (const row of rows) {
    if (row?._id !== undefined) {
      await col.updateOne({ _id: row._id }, { $set: setFields }, sessionOpt);
    } else if (row?.[idField] !== undefined) {
      await col.updateOne({ [idField]: row[idField] }, { $set: setFields }, sessionOpt);
    }
  }
}

async function deleteMatchingRecords(
  col: any,
  filter: Record<string, any>,
  idField: "_id" | "chunkId",
  session: any = null
): Promise<void> {
  const sessionOpt = session ? { session } : {};
  if (typeof col?.deleteMany === "function") {
    await col.deleteMany(filter, sessionOpt);
    return;
  }
  const rows = await col.find(filter, sessionOpt).toArray();
  for (const row of rows) {
    if (row?._id !== undefined && typeof col?.deleteOne === "function") {
      await col.deleteOne({ _id: row._id }, sessionOpt);
    } else if (row?.[idField] !== undefined && typeof col?.deleteOne === "function") {
      await col.deleteOne({ [idField]: row[idField] }, sessionOpt);
    }
  }
}

const ensuredRagDbs = new WeakSet<object>();

function isObsoleteUniqueDocIndex(idx: any): boolean {
  if (!idx || !idx.unique || !idx.key || typeof idx.name !== "string") {
    return false;
  }
  const keys = Object.keys(idx.key);
  return (
    keys.length === 4 &&
    idx.key.documentId === 1 &&
    idx.key.version === 1 &&
    idx.key.organizationId === 1 &&
    idx.key.isDemo === 1
  );
}

export async function ensureOrgRagIndexes(db: any): Promise<void> {
  if (!db || db?.isInMemory || ensuredRagDbs.has(db)) return;
  const docsCol = db.collection(ORG_RAG_DOCUMENTS_COLLECTION);
  const chunksCol = db.collection(ORG_RAG_CHUNKS_COLLECTION);
  if (typeof docsCol?.createIndex !== "function" || typeof chunksCol?.createIndex !== "function") {
    return;
  }

  if (typeof docsCol?.indexes === "function" && typeof docsCol?.dropIndex === "function") {
    let existingIndexes: any[] = [];
    try {
      existingIndexes = await docsCol.indexes();
    } catch (err: any) {
      if (err?.code !== 26 && !/ns does not exist/i.test(err?.message || "")) {
        throw err;
      }
    }
    for (const idx of existingIndexes) {
      if (isObsoleteUniqueDocIndex(idx)) {
        await docsCol.dropIndex(idx.name);
      }
    }
  }

  await Promise.all([
    docsCol.createIndex(
      { documentId: 1, version: 1, visibility: 1, organizationId: 1, siteId: 1, isDemo: 1 },
      { unique: true }
    ),
    docsCol.createIndex(
      { documentId: 1, visibility: 1, organizationId: 1, siteId: 1, isDemo: 1 },
      {
        unique: true,
        partialFilterExpression: { status: "active" },
        name: "uniq_active_org_rag_document_scope",
      }
    ),
    docsCol.createIndex({ visibility: 1, status: 1, isDemo: 1, organizationId: 1, siteId: 1 }),
    docsCol.createIndex({ documentId: 1, contentHash: 1 }),
    chunksCol.createIndex({ chunkId: 1 }, { unique: true }),
    chunksCol.createIndex({ visibility: 1, status: 1, isDemo: 1, organizationId: 1, siteId: 1 }),
    chunksCol.createIndex({
      documentId: 1,
      documentVersion: 1,
      organizationId: 1,
      siteId: 1,
      isDemo: 1,
    }),
  ]);
  ensuredRagDbs.add(db);
}

export async function ingestRagDocument(
  db: any,
  input: OrgRagDocumentInput
): Promise<{
  action: "inserted" | "version_updated" | "skipped_duplicate";
  documentId: string;
  version: string;
  chunkCount: number;
  contentHash: string;
}> {
  if (input.visibility === "org_policy" && !normalizeNonEmpty(input.organizationId)) {
    throw new RagScopeError("org_policy documents require a non-empty organizationId.");
  }
  if (!normalizeNonEmpty(input.documentId) || !normalizeNonEmpty(input.version)) {
    throw new Error("documentId and version are required.");
  }
  if (!Array.isArray(input.sections) || input.sections.length === 0) {
    throw new Error(`Document '${input.documentId}' must contain at least one section.`);
  }

  await ensureOrgRagIndexes(db);

  const docsCol = db.collection(ORG_RAG_DOCUMENTS_COLLECTION);
  const chunksCol = db.collection(ORG_RAG_CHUNKS_COLLECTION);

  const normalizedOrgId =
    input.visibility === "shared_guideline" ? null : normalizeNonEmpty(input.organizationId);
  const normalizedSiteId =
    input.visibility === "shared_guideline" ? null : normalizeNonEmpty(input.siteId);

  const sectionRecords = input.sections.map((sec) => {
    const contentHash = sha256Hex(
      `${sec.sectionId}|${sec.sectionTitle}|${sec.content}|${(sec.keywords || []).join(",")}`
    );
    return {
      ...sec,
      contentHash,
    };
  });

  const compositeHash = sha256Hex(
    `${input.title}|${input.issuingOrganization}|${input.version}|` +
      sectionRecords.map((s) => s.contentHash).join("|")
  );

  const identityFilter = {
    documentId: input.documentId,
    visibility: input.visibility,
    organizationId: normalizedOrgId,
    siteId: normalizedSiteId,
    isDemo: Boolean(input.isDemo),
  };

  const logicalScopeKey = buildLogicalDocumentScopeKey(identityFilter);

  return withScopeLock(logicalScopeKey, async () => {
    const executeIngestion = async (session: any | null) => {
      const sessionOpt = session ? { session } : {};
      const existingDocs = await docsCol.find(identityFilter, sessionOpt).toArray();
      const sameVersionConflictingDoc = existingDocs.find(
        (d: any) => d.version === input.version && d.contentHash !== compositeHash
      );
      if (sameVersionConflictingDoc) {
        throw new RagVersionConflictError(
          `Version '${input.version}' of document '${input.documentId}' already exists in this scope with different content. Increment the document version to publish changes.`
        );
      }

      const sameActiveDoc = existingDocs.find(
        (d: any) =>
          d.version === input.version &&
          d.contentHash === compositeHash &&
          d.status === "active"
      );

      if (sameActiveDoc) {
        return {
          action: "skipped_duplicate" as const,
          documentId: input.documentId,
          version: input.version,
          chunkCount: sectionRecords.length,
          contentHash: compositeHash,
        };
      }

      const nowIso = new Date().toISOString();
      const priorActiveVersions = existingDocs
        .filter((d: any) => d.status === "active")
        .map((d: any) => d.version);
      const hadActiveVersion = priorActiveVersions.length > 0;

      const docRecord = {
        documentId: input.documentId,
        organizationId: normalizedOrgId,
        siteId: normalizedSiteId,
        visibility: input.visibility,
        title: input.title,
        issuingOrganization: input.issuingOrganization,
        category: input.category,
        version: input.version,
        publicationDate: input.publicationDate ?? null,
        effectiveDate: input.effectiveDate ?? null,
        status: (hadActiveVersion ? "staging" : "active") as RagDocumentStatus,
        isDemo: Boolean(input.isDemo),
        isSynthetic: Boolean(input.isSynthetic),
        sourceReference: input.sourceReference,
        sourceType: input.sourceType,
        licenseOrPermissionStatus: input.licenseOrPermissionStatus,
        contentHash: compositeHash,
        uploadedBy: input.uploadedBy,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      // Phase 1: Write new chunks and document before superseding any active version.
      // If any write fails here, clean up partial records and report cleanup status explicitly.
      try {
        for (const sec of sectionRecords) {
          const chunkId = buildChunkId({
            documentId: input.documentId,
            version: input.version,
            visibility: input.visibility,
            organizationId: normalizedOrgId,
            siteId: normalizedSiteId,
            isDemo: Boolean(input.isDemo),
            sectionId: sec.sectionId,
          });

          const chunkRecord = {
            chunkId,
            documentId: input.documentId,
            documentVersion: input.version,
            documentTitle: input.title,
            issuingOrganization: input.issuingOrganization,
            publicationDate: input.publicationDate || "",
            organizationId: normalizedOrgId,
            siteId: normalizedSiteId,
            visibility: input.visibility,
            status: (hadActiveVersion ? "staging" : "active") as RagDocumentStatus,
            sectionId: sec.sectionId,
            sectionTitle: sec.sectionTitle,
            page: sec.page ?? 1,
            content: sec.content,
            keywords: sec.keywords || [],
            contentHash: sec.contentHash,
            isDemo: Boolean(input.isDemo),
            createdAt: nowIso,
          };

          await chunksCol.updateOne(
            { chunkId },
            { $set: chunkRecord },
            { upsert: true, ...sessionOpt }
          );
        }

        await docsCol.updateOne(
          {
            ...identityFilter,
            version: input.version,
          },
          { $set: docRecord },
          { upsert: true, ...sessionOpt }
        );
      } catch (err) {
        if (session) {
          throw err;
        }
        let rollbackError: unknown | null = null;
        try {
          await deleteMatchingRecords(
            docsCol,
            { ...identityFilter, version: input.version },
            "_id"
          );
          await deleteMatchingRecords(
            chunksCol,
            { ...identityFilter, documentVersion: input.version },
            "chunkId"
          );
        } catch (cleanupErr) {
          rollbackError = cleanupErr;
        }
        const rollbackSucceeded = rollbackError === null;
        throw new RagIngestionError({
          message: rollbackSucceeded
            ? `RAG ingestion staging failed for '${input.documentId}' v${input.version}: ${errorMessage(err)}. Cleanup succeeded; prior active version remains intact.`
            : `RAG ingestion staging failed for '${input.documentId}' v${input.version}: ${errorMessage(err)}. Cleanup ALSO FAILED (${errorMessage(rollbackError)}); orphaned records may remain.`,
          originalError: err,
          rollbackSucceeded,
          rollbackError,
          phase: "staging",
          documentId: input.documentId,
          version: input.version,
          potentiallyInconsistent: !rollbackSucceeded,
        });
      }

      // Phase 2: Cutover from prior active version(s) to the newly staged version.
      // If cutover fails, restore prior active version(s) and surface any rollback error explicitly.
      if (hadActiveVersion) {
        try {
          for (const prevVer of priorActiveVersions) {
            await markMatchingStatus(
              docsCol,
              { ...identityFilter, version: prevVer, status: "active" },
              { status: "superseded", updatedAt: nowIso },
              "_id",
              session
            );
            await markMatchingStatus(
              chunksCol,
              { ...identityFilter, documentVersion: prevVer, status: "active" },
              { status: "superseded" },
              "chunkId",
              session
            );
          }

          await markMatchingStatus(
            docsCol,
            { ...identityFilter, version: input.version },
            { status: "active", updatedAt: nowIso },
            "_id",
            session
          );
          await markMatchingStatus(
            chunksCol,
            { ...identityFilter, documentVersion: input.version },
            { status: "active" },
            "chunkId",
            session
          );
        } catch (err) {
          if (session) {
            throw err;
          }
          let rollbackError: unknown | null = null;
          try {
            for (const prevVer of priorActiveVersions) {
              await markMatchingStatus(
                docsCol,
                { ...identityFilter, version: prevVer },
                { status: "active", updatedAt: new Date().toISOString() },
                "_id"
              );
              await markMatchingStatus(
                chunksCol,
                { ...identityFilter, documentVersion: prevVer },
                { status: "active" },
                "chunkId"
              );
            }
            await deleteMatchingRecords(
              docsCol,
              { ...identityFilter, version: input.version },
              "_id"
            );
            await deleteMatchingRecords(
              chunksCol,
              { ...identityFilter, documentVersion: input.version },
              "chunkId"
            );
          } catch (rbErr) {
            rollbackError = rbErr;
          }
          const rollbackSucceeded = rollbackError === null;
          throw new RagIngestionError({
            message: rollbackSucceeded
              ? `RAG ingestion cutover failed for '${input.documentId}' v${input.version}: ${errorMessage(err)}. Rollback succeeded; prior active version restored.`
              : `CRITICAL: RAG ingestion cutover failed for '${input.documentId}' v${input.version}: ${errorMessage(err)}. Rollback ALSO FAILED (${errorMessage(rollbackError)}); document state is potentially inconsistent.`,
            originalError: err,
            rollbackSucceeded,
            rollbackError,
            phase: "cutover",
            documentId: input.documentId,
            version: input.version,
            potentiallyInconsistent: !rollbackSucceeded,
          });
        }
      }

      return {
        action: (hadActiveVersion ? "version_updated" : "inserted") as
          | "inserted"
          | "version_updated",
        documentId: input.documentId,
        version: input.version,
        chunkCount: sectionRecords.length,
        contentHash: compositeHash,
      };
    };

    if (db?.isInMemory) {
      return executeIngestion(null);
    }

    const { result } = await runWithMongoTransactionIfSupported(executeIngestion);
    return result;
  });
}

export async function archiveRagDocument(
  db: any,
  options: {
    documentId: string;
    organizationId: string | null;
    siteId?: string | null;
    visibility?: RagVisibility;
    isDemo: boolean;
    version?: string;
  }
): Promise<void> {
  const nowIso = new Date().toISOString();
  const normalizedOrgId = normalizeNonEmpty(options.organizationId);
  const siteFilter =
    options.siteId !== undefined ? { siteId: normalizeNonEmpty(options.siteId) } : {};
  const visibilityFilter =
    options.visibility !== undefined ? { visibility: options.visibility } : {};
  const docFilter: any = {
    documentId: options.documentId,
    organizationId: normalizedOrgId,
    isDemo: Boolean(options.isDemo),
    ...siteFilter,
    ...visibilityFilter,
    ...(options.version ? { version: options.version } : {}),
  };
  const chunkFilter: any = {
    documentId: options.documentId,
    organizationId: normalizedOrgId,
    isDemo: Boolean(options.isDemo),
    ...siteFilter,
    ...visibilityFilter,
    ...(options.version ? { documentVersion: options.version } : {}),
  };

  await markMatchingStatus(
    db.collection(ORG_RAG_DOCUMENTS_COLLECTION),
    docFilter,
    { status: "archived", updatedAt: nowIso },
    "_id"
  );
  await markMatchingStatus(
    db.collection(ORG_RAG_CHUNKS_COLLECTION),
    chunkFilter,
    { status: "archived" },
    "chunkId"
  );
}

/**
 * Pre-retrieval MongoDB authorization query.
 * Fetches ONLY active documents and chunks that belong to:
 *  - Approved active shared_guideline documents (non-demo, or demo when isDemo=true), OR
 *  - Active org_policy documents matching exact organizationId, isDemo, and siteId (or org-wide siteId=null).
 * Fails closed if organizationId is missing or if MongoDB is unavailable.
 */
export async function queryAuthorizedRagChunks(
  db: any,
  scope: { organizationId: string | null; siteId?: string | null; isDemo: boolean }
): Promise<AuthorizedRagChunkPayload[]> {
  const callerOrgId = normalizeNonEmpty(scope.organizationId);
  if (!callerOrgId) {
    throw new RagScopeError("Verified organizationId is required before retrieving RAG documents.");
  }
  const callerSiteId = normalizeNonEmpty(scope.siteId);
  const callerIsDemo = Boolean(scope.isDemo);

  const docsCol = db.collection(ORG_RAG_DOCUMENTS_COLLECTION);
  const chunksCol = db.collection(ORG_RAG_CHUNKS_COLLECTION);

  // Query active documents separately and apply strict JS guard for in-memory test adapter parity
  const activeDocs = await docsCol.find({ status: "active" }).toArray();
  const authorizedDocs = activeDocs.filter((doc: any) => {
    if (doc?.status !== "active") return false;
    if (doc?.visibility === "shared_guideline") {
      if (Boolean(doc?.isDemo) && !callerIsDemo) return false;
      return true;
    }
    if (doc?.visibility === "org_policy") {
      if (Boolean(doc?.isDemo) !== callerIsDemo) return false;
      const docOrg = normalizeNonEmpty(doc?.organizationId);
      if (!docOrg || docOrg !== callerOrgId) return false;
      const docSite = normalizeNonEmpty(doc?.siteId);
      if (docSite && (!callerSiteId || docSite !== callerSiteId)) return false;
      return true;
    }
    return false;
  });

  if (authorizedDocs.length === 0) {
    return [];
  }

  const docByKey = new Map<string, any>();
  for (const doc of authorizedDocs) {
    docByKey.set(
      buildDocumentScopeKey({
        documentId: doc.documentId,
        version: doc.version,
        visibility: doc.visibility,
        organizationId: doc.organizationId ?? null,
        siteId: doc.siteId ?? null,
        isDemo: Boolean(doc.isDemo),
      }),
      doc
    );
  }

  const activeChunks = await chunksCol.find({ status: "active" }).toArray();
  const authorizedChunks: AuthorizedRagChunkPayload[] = [];

  for (const ch of activeChunks) {
    if (ch?.status !== "active") continue;
    const parentDoc = docByKey.get(
      buildDocumentScopeKey({
        documentId: ch.documentId,
        version: ch.documentVersion,
        visibility: ch.visibility,
        organizationId: ch.organizationId ?? null,
        siteId: ch.siteId ?? null,
        isDemo: Boolean(ch.isDemo),
      })
    );
    if (!parentDoc) continue;

    authorizedChunks.push({
      chunk_id: ch.chunkId,
      document_id: ch.documentId,
      document_title: parentDoc.title || ch.documentTitle || "",
      issuing_organization: parentDoc.issuingOrganization || ch.issuingOrganization || "",
      version: parentDoc.version || ch.documentVersion || "1.0",
      publication_date: parentDoc.publicationDate || ch.publicationDate || "",
      visibility: parentDoc.visibility,
      status: parentDoc.status,
      organization_id: parentDoc.organizationId ?? null,
      site_id: parentDoc.siteId ?? null,
      is_demo: Boolean(parentDoc.isDemo),
      section_id: ch.sectionId,
      section_title: ch.sectionTitle,
      page: typeof ch.page === "number" ? ch.page : 1,
      content: ch.content,
      keywords: Array.isArray(ch.keywords) ? ch.keywords : [],
      content_hash: ch.contentHash,
    });
  }

  return authorizedChunks;
}

export interface VerifiedRagScope {
  organizationId: string;
  siteId: string | null;
  isDemo: boolean;
}

export interface RagAuditEventInput {
  documentId: string;
  organizationId: string | null;
  siteId: string | null;
  isDemo: boolean;
  coordinatorId: string;
  action: RagAuditAction;
  version: string;
}

export async function recordRagAuditEvent(
  db: any,
  event: RagAuditEventInput,
  session: any = null
): Promise<void> {
  const auditCol = db.collection(ORG_RAG_AUDIT_LOGS_COLLECTION);
  const sessionOpt = session ? { session } : {};
  await auditCol.insertOne(
    {
      auditId: `RAGA-${crypto.randomUUID()}`,
      documentId: event.documentId,
      organizationId: event.organizationId,
      siteId: event.siteId,
      isDemo: Boolean(event.isDemo),
      coordinatorId: event.coordinatorId,
      action: event.action,
      version: event.version,
      timestamp: new Date().toISOString(),
    },
    sessionOpt
  );
}

export async function executeDocumentManagementWrite<T>(
  db: any,
  work: (session: any | null) => Promise<T>,
  options?: { requireTransaction?: boolean }
): Promise<{ usedTransaction: boolean; result: T }> {
  const mustUseTransaction =
    options?.requireTransaction ??
    (process.env.NODE_ENV === "production" && !db?.isInMemory);

  if (mustUseTransaction) {
    if (db?.isInMemory) {
      throw new RagTransactionRequiredError(
        "Document management writes require a persistent transactional MongoDB deployment."
      );
    }
    const txSupported = await supportsMongoTransactions();
    if (!txSupported) {
      throw new RagTransactionRequiredError(
        "Document management writes require MongoDB transaction support in production."
      );
    }
    const res = await runWithMongoTransactionIfSupported(work);
    if (!res.usedTransaction) {
      throw new RagTransactionRequiredError(
        "Document management writes failed to acquire a MongoDB transaction."
      );
    }
    return res;
  }

  if (db?.isInMemory) {
    const result = await work(null);
    return { usedTransaction: false, result };
  }

  return runWithMongoTransactionIfSupported(work);
}

function isDocAuthorizedForScope(doc: any, scope: VerifiedRagScope): boolean {
  const callerOrgId = normalizeNonEmpty(scope.organizationId);
  if (!callerOrgId) return false;
  const callerSiteId = normalizeNonEmpty(scope.siteId);
  const callerIsDemo = Boolean(scope.isDemo);

  if (doc?.visibility === "shared_guideline") {
    if (doc?.status !== "active") return false;
    if (Boolean(doc?.isDemo) && !callerIsDemo) return false;
    return true;
  }
  if (doc?.visibility === "org_policy") {
    if (Boolean(doc?.isDemo) !== callerIsDemo) return false;
    const docOrg = normalizeNonEmpty(doc?.organizationId);
    if (!docOrg || docOrg !== callerOrgId) return false;
    const docSite = normalizeNonEmpty(doc?.siteId);
    if (docSite && (!callerSiteId || docSite !== callerSiteId)) return false;
    return true;
  }
  return false;
}

export async function listAuthorizedRagDocuments(
  db: any,
  scope: VerifiedRagScope
): Promise<{ documents: any[]; auditLogs: any[] }> {
  const callerOrgId = normalizeNonEmpty(scope.organizationId);
  if (!callerOrgId) {
    throw new RagScopeError("Verified organizationId is required.");
  }

  const allDocs = await db.collection(ORG_RAG_DOCUMENTS_COLLECTION).find({}).toArray();
  const visibleDocs = allDocs.filter((doc: any) => isDocAuthorizedForScope(doc, scope));

  // Group by logical document scope, choosing active > draft > latest updatedAt as summary
  const statusRank: Record<string, number> = {
    active: 4,
    draft: 3,
    superseded: 2,
    archived: 1,
    staging: 0,
  };

  const grouped = new Map<string, any[]>();
  for (const doc of visibleDocs) {
    if (doc.status === "staging") continue;
    const key = buildLogicalDocumentScopeKey({
      documentId: doc.documentId,
      visibility: doc.visibility,
      organizationId: doc.organizationId ?? null,
      siteId: doc.siteId ?? null,
      isDemo: Boolean(doc.isDemo),
    });
    const list = grouped.get(key) || [];
    list.push(doc);
    grouped.set(key, list);
  }

  const summaries: any[] = [];
  for (const versions of grouped.values()) {
    versions.sort((a, b) => {
      const rankDiff = (statusRank[b.status] || 0) - (statusRank[a.status] || 0);
      if (rankDiff !== 0) return rankDiff;
      return String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
    });
    const primary = versions[0];
    summaries.push({
      documentId: primary.documentId,
      title: primary.title,
      category: primary.category,
      version: primary.version,
      status: primary.status,
      visibility: primary.visibility,
      organizationId: primary.organizationId ?? null,
      siteId: primary.siteId ?? null,
      isDemo: Boolean(primary.isDemo),
      isSynthetic: Boolean(primary.isSynthetic),
      issuingOrganization: primary.issuingOrganization,
      sourceReference: primary.sourceReference,
      effectiveDate: primary.effectiveDate ?? null,
      publicationDate: primary.publicationDate ?? null,
      publishedBy: primary.publishedBy ?? null,
      publishedAt: primary.publishedAt ?? null,
      updatedAt: primary.updatedAt,
      readOnly:
        primary.visibility === "shared_guideline" ||
        (primary.visibility === "org_policy" && !normalizeNonEmpty(primary.siteId)),
      versionCount: versions.length,
      hasDraft: versions.some((v) => v.status === "draft"),
      hasActive: versions.some((v) => v.status === "active"),
    });
  }

  summaries.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));

  const allAudits = await db.collection(ORG_RAG_AUDIT_LOGS_COLLECTION).find({}).toArray();
  const scopedAudits = allAudits
    .filter(
      (a: any) =>
        a.organizationId === callerOrgId &&
        Boolean(a.isDemo) === Boolean(scope.isDemo) &&
        (!a.siteId || a.siteId === normalizeNonEmpty(scope.siteId))
    )
    .sort((a: any, b: any) => String(b.timestamp || "").localeCompare(String(a.timestamp || "")))
    .slice(0, 50);

  return { documents: summaries, auditLogs: scopedAudits };
}

export async function getAuthorizedRagDocumentDetail(
  db: any,
  scope: VerifiedRagScope,
  documentId: string
): Promise<{
  documentId: string;
  readOnly: boolean;
  versions: any[];
  auditLogs: any[];
}> {
  const callerOrgId = normalizeNonEmpty(scope.organizationId);
  if (!callerOrgId) {
    throw new RagScopeError("Verified organizationId is required.");
  }

  const docs = await db
    .collection(ORG_RAG_DOCUMENTS_COLLECTION)
    .find({ documentId })
    .toArray();
  const visible = docs.filter(
    (d: any) => d.status !== "staging" && isDocAuthorizedForScope(d, scope)
  );
  if (visible.length === 0) {
    throw new RagNotFoundError(`Document '${documentId}' not found in your authorized scope.`);
  }

  visible.sort((a: any, b: any) =>
    String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""))
  );

  // Reconstruct markdownContent if migrated/ingested without stored markdownContent
  const chunksCol = db.collection(ORG_RAG_CHUNKS_COLLECTION);
  const allDocChunks = await chunksCol.find({ documentId }).toArray();

  const versions = visible.map((v: any) => {
    let markdown = v.markdownContent || "";
    if (!markdown) {
      const matchingChunks = allDocChunks.filter(
        (c: any) =>
          c.documentVersion === v.version &&
          c.visibility === v.visibility &&
          (c.organizationId ?? null) === (v.organizationId ?? null) &&
          (c.siteId ?? null) === (v.siteId ?? null) &&
          Boolean(c.isDemo) === Boolean(v.isDemo)
      );
      markdown = [
        `# ${v.title}`,
        `**Issuing Organization:** ${v.issuingOrganization}`,
        `**Version:** ${v.version}`,
        ...matchingChunks.map(
          (c: any) => `## ${c.sectionId}: ${c.sectionTitle}\n${c.content}`
        ),
      ].join("\n\n");
    }
    return {
      ...v,
      markdownContent: markdown,
    };
  });

  const isReadOnly =
    versions[0].visibility === "shared_guideline" ||
    !normalizeNonEmpty(versions[0].siteId);

  const audits = await db
    .collection(ORG_RAG_AUDIT_LOGS_COLLECTION)
    .find({ documentId })
    .toArray();
  const scopedAudits = audits
    .filter(
      (a: any) =>
        a.organizationId === callerOrgId &&
        Boolean(a.isDemo) === Boolean(scope.isDemo) &&
        (!a.siteId || a.siteId === normalizeNonEmpty(scope.siteId))
    )
    .sort((a: any, b: any) => String(b.timestamp || "").localeCompare(String(a.timestamp || "")));

  return {
    documentId,
    readOnly: isReadOnly,
    versions,
    auditLogs: scopedAudits,
  };
}

export async function saveDraftRagDocument(
  db: any,
  scope: VerifiedRagScope,
  coordinatorId: string,
  input: {
    documentId: string;
    title?: string;
    category?: string;
    version: string;
    markdownContent: string;
    sourceReference?: string;
    effectiveDate?: string | null;
    publicationDate?: string | null;
    visibility?: string;
    expectedLatestVersion?: string;
  },
  mode: "create" | "update_draft" | "new_version",
  options?: { requireTransaction?: boolean }
): Promise<{
  documentId: string;
  version: string;
  status: "draft";
  chunkCount: number;
  contentHash: string;
}> {
  const callerOrgId = normalizeNonEmpty(scope.organizationId);
  const callerSiteId = normalizeNonEmpty(scope.siteId);
  if (!callerOrgId || !callerSiteId) {
    throw new RagScopeError(
      "Verified organizationId and siteId are required to manage organizational documents."
    );
  }
  if (input.visibility && input.visibility !== "org_policy") {
    throw new RagReadOnlyError("Shared clinical guidelines are read-only and cannot be modified.");
  }

  const docId = normalizeNonEmpty(input.documentId);
  const ver = normalizeNonEmpty(input.version);
  if (!docId || !ver || typeof input.markdownContent !== "string" || !input.markdownContent.trim()) {
    throw new Error("documentId, version, and markdownContent are required.");
  }

  const parsed = parseMarkdownDocument(input.markdownContent, {
    documentId: docId,
    organizationId: callerOrgId,
    siteId: callerSiteId,
    visibility: "org_policy",
    title: normalizeNonEmpty(input.title) || undefined,
    category: normalizeNonEmpty(input.category) || "Operational SOP",
    version: ver,
    effectiveDate: input.effectiveDate ?? null,
    publicationDate: input.publicationDate ?? null,
    issuingOrganization: callerOrgId,
    isDemo: Boolean(scope.isDemo),
    isSynthetic: Boolean(scope.isDemo),
    sourceReference: normalizeNonEmpty(input.sourceReference) || `${docId}.md`,
    licenseOrPermissionStatus: scope.isDemo
      ? "synthetic_demo_sop"
      : "org_internal_draft",
    uploadedBy: coordinatorId,
  });

  await ensureOrgRagIndexes(db);

  const sectionRecords = parsed.sections.map((sec) => ({
    ...sec,
    contentHash: sha256Hex(
      `${sec.sectionId}|${sec.sectionTitle}|${sec.content}|${(sec.keywords || []).join(",")}`
    ),
  }));
  const compositeHash = sha256Hex(
    `${parsed.title}|${parsed.issuingOrganization}|${parsed.version}|` +
      sectionRecords.map((s) => s.contentHash).join("|")
  );

  const identityFilter = {
    documentId: docId,
    visibility: "org_policy" as const,
    organizationId: callerOrgId,
    siteId: callerSiteId,
    isDemo: Boolean(scope.isDemo),
  };
  const logicalScopeKey = buildLogicalDocumentScopeKey(identityFilter);

  return withScopeLock(logicalScopeKey, async () => {
    const { result } = await executeDocumentManagementWrite(
      db,
      async (session) => {
        const sessionOpt = session ? { session } : {};
        const docsCol = db.collection(ORG_RAG_DOCUMENTS_COLLECTION);
        const chunksCol = db.collection(ORG_RAG_CHUNKS_COLLECTION);

        // Check if a shared_guideline exists with this documentId
        const sharedExists = await docsCol
          .find({ documentId: docId, visibility: "shared_guideline" }, sessionOpt)
          .toArray();
        if (sharedExists.length > 0) {
          throw new RagReadOnlyError(
            "Shared clinical guidelines are read-only and cannot be modified."
          );
        }

        const existingDocs = await docsCol.find(identityFilter, sessionOpt).toArray();
        const existingSameVer = existingDocs.find((d: any) => d.version === ver);

        if (mode === "create") {
          if (existingDocs.length > 0) {
            throw new RagVersionConflictError(
              `Document '${docId}' already exists in your site scope. Use New Version instead.`
            );
          }
        } else if (mode === "update_draft") {
          if (!existingSameVer) {
            throw new RagNotFoundError(`Draft version '${ver}' of '${docId}' not found.`);
          }
          if (existingSameVer.status !== "draft") {
            throw new RagVersionConflictError(
              `Version '${ver}' has status '${existingSameVer.status}' and cannot be edited in place. Create a new version instead.`
            );
          }
        } else if (mode === "new_version") {
          if (existingDocs.length === 0) {
            throw new RagNotFoundError(`Document '${docId}' not found in your site scope.`);
          }
          if (existingSameVer) {
            throw new RagVersionConflictError(
              `Version '${ver}' of '${docId}' already exists. Increment the version number.`
            );
          }
          if (input.expectedLatestVersion) {
            const activeOrLatest = existingDocs
              .slice()
              .sort((a: any, b: any) =>
                String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""))
              )[0];
            if (activeOrLatest && activeOrLatest.version !== input.expectedLatestVersion) {
              throw new RagVersionConflictError(
                `Stale version base: expected '${input.expectedLatestVersion}', found '${activeOrLatest.version}'.`
              );
            }
          }
        }

        const nowIso = new Date().toISOString();
        const docRecord = {
          documentId: docId,
          organizationId: callerOrgId,
          siteId: callerSiteId,
          visibility: "org_policy" as const,
          title: parsed.title,
          issuingOrganization: parsed.issuingOrganization,
          category: parsed.category,
          version: ver,
          publicationDate: parsed.publicationDate ?? null,
          effectiveDate: parsed.effectiveDate ?? null,
          status: "draft" as RagDocumentStatus,
          isDemo: Boolean(scope.isDemo),
          isSynthetic: Boolean(scope.isDemo),
          sourceReference: parsed.sourceReference,
          sourceType: "markdown" as const,
          licenseOrPermissionStatus: parsed.licenseOrPermissionStatus,
          contentHash: compositeHash,
          markdownContent: input.markdownContent,
          uploadedBy: existingSameVer?.uploadedBy || coordinatorId,
          publishedBy: null,
          publishedAt: null,
          createdAt: existingSameVer?.createdAt || nowIso,
          updatedAt: nowIso,
        };

        if (mode === "update_draft") {
          await deleteMatchingRecords(
            chunksCol,
            { ...identityFilter, documentVersion: ver },
            "chunkId",
            session
          );
        }

        for (const sec of sectionRecords) {
          const chunkId = buildChunkId({
            documentId: docId,
            version: ver,
            visibility: "org_policy",
            organizationId: callerOrgId,
            siteId: callerSiteId,
            isDemo: Boolean(scope.isDemo),
            sectionId: sec.sectionId,
          });
          await chunksCol.updateOne(
            { chunkId },
            {
              $set: {
                chunkId,
                documentId: docId,
                documentVersion: ver,
                documentTitle: parsed.title,
                issuingOrganization: parsed.issuingOrganization,
                publicationDate: parsed.publicationDate || "",
                organizationId: callerOrgId,
                siteId: callerSiteId,
                visibility: "org_policy",
                status: "draft" as RagDocumentStatus,
                sectionId: sec.sectionId,
                sectionTitle: sec.sectionTitle,
                page: sec.page ?? 1,
                content: sec.content,
                keywords: sec.keywords || [],
                contentHash: sec.contentHash,
                isDemo: Boolean(scope.isDemo),
                createdAt: nowIso,
              },
            },
            { upsert: true, ...sessionOpt }
          );
        }

        await docsCol.updateOne(
          { ...identityFilter, version: ver },
          { $set: docRecord },
          { upsert: true, ...sessionOpt }
        );

        const auditAction: RagAuditAction =
          mode === "create"
            ? "document_created"
            : mode === "update_draft"
              ? "draft_updated"
              : "version_created";

        await recordRagAuditEvent(
          db,
          {
            documentId: docId,
            organizationId: callerOrgId,
            siteId: callerSiteId,
            isDemo: Boolean(scope.isDemo),
            coordinatorId,
            action: auditAction,
            version: ver,
          },
          session
        );

        return {
          documentId: docId,
          version: ver,
          status: "draft" as const,
          chunkCount: sectionRecords.length,
          contentHash: compositeHash,
        };
      },
      options
    );
    return result;
  });
}

export async function publishRagDocumentVersion(
  db: any,
  scope: VerifiedRagScope,
  coordinatorId: string,
  params: {
    documentId: string;
    version: string;
    expectedActiveVersion?: string | null;
  },
  options?: { requireTransaction?: boolean }
): Promise<{
  documentId: string;
  version: string;
  status: "active";
  publishedBy: string;
  publishedAt: string;
}> {
  const callerOrgId = normalizeNonEmpty(scope.organizationId);
  const callerSiteId = normalizeNonEmpty(scope.siteId);
  if (!callerOrgId || !callerSiteId) {
    throw new RagScopeError("Verified organizationId and siteId are required to publish documents.");
  }

  const docId = normalizeNonEmpty(params.documentId);
  const ver = normalizeNonEmpty(params.version);
  if (!docId || !ver) {
    throw new Error("documentId and version are required.");
  }

  const identityFilter = {
    documentId: docId,
    visibility: "org_policy" as const,
    organizationId: callerOrgId,
    siteId: callerSiteId,
    isDemo: Boolean(scope.isDemo),
  };
  const logicalScopeKey = buildLogicalDocumentScopeKey(identityFilter);

  return withScopeLock(logicalScopeKey, async () => {
    const { result } = await executeDocumentManagementWrite(
      db,
      async (session) => {
        const sessionOpt = session ? { session } : {};
        const docsCol = db.collection(ORG_RAG_DOCUMENTS_COLLECTION);
        const chunksCol = db.collection(ORG_RAG_CHUNKS_COLLECTION);

        const sharedExists = await docsCol
          .find({ documentId: docId, visibility: "shared_guideline" }, sessionOpt)
          .toArray();
        if (sharedExists.length > 0) {
          throw new RagReadOnlyError("Shared clinical guidelines cannot be published or modified.");
        }

        const existingDocs = await docsCol.find(identityFilter, sessionOpt).toArray();
        const target = existingDocs.find((d: any) => d.version === ver);
        if (!target) {
          throw new RagNotFoundError(`Version '${ver}' of '${docId}' not found in your site scope.`);
        }
        if (target.status !== "draft") {
          throw new RagVersionConflictError(
            `Only 'draft' versions can be published; version '${ver}' is '${target.status}'.`
          );
        }

        const priorActiveVersions = existingDocs
          .filter((d: any) => d.status === "active")
          .map((d: any) => d.version);

        if (params.expectedActiveVersion !== undefined) {
          const currentActive = priorActiveVersions[0] ?? null;
          if (currentActive !== params.expectedActiveVersion) {
            throw new RagVersionConflictError(
              `Stale active version: expected '${params.expectedActiveVersion}', found '${currentActive}'.`
            );
          }
        }

        const nowIso = new Date().toISOString();
        try {
          for (const prevVer of priorActiveVersions) {
            await markMatchingStatus(
              docsCol,
              { ...identityFilter, version: prevVer, status: "active" },
              { status: "superseded", updatedAt: nowIso },
              "_id",
              session
            );
            await markMatchingStatus(
              chunksCol,
              { ...identityFilter, documentVersion: prevVer, status: "active" },
              { status: "superseded" },
              "chunkId",
              session
            );
          }

          await markMatchingStatus(
            docsCol,
            { ...identityFilter, version: ver },
            {
              status: "active",
              publishedBy: coordinatorId,
              publishedAt: nowIso,
              publicationDate: target.publicationDate || nowIso.slice(0, 10),
              updatedAt: nowIso,
            },
            "_id",
            session
          );
          await markMatchingStatus(
            chunksCol,
            { ...identityFilter, documentVersion: ver },
            {
              status: "active",
              publicationDate: target.publicationDate || nowIso.slice(0, 10),
            },
            "chunkId",
            session
          );

          await recordRagAuditEvent(
            db,
            {
              documentId: docId,
              organizationId: callerOrgId,
              siteId: callerSiteId,
              isDemo: Boolean(scope.isDemo),
              coordinatorId,
              action: "document_published",
              version: ver,
            },
            session
          );
        } catch (err) {
          if (session) throw err;
          let rollbackError: unknown | null = null;
          try {
            for (const prevVer of priorActiveVersions) {
              await markMatchingStatus(
                docsCol,
                { ...identityFilter, version: prevVer },
                { status: "active", updatedAt: new Date().toISOString() },
                "_id"
              );
              await markMatchingStatus(
                chunksCol,
                { ...identityFilter, documentVersion: prevVer },
                { status: "active" },
                "chunkId"
              );
            }
            await markMatchingStatus(
              docsCol,
              { ...identityFilter, version: ver },
              { status: "draft", updatedAt: new Date().toISOString() },
              "_id"
            );
            await markMatchingStatus(
              chunksCol,
              { ...identityFilter, documentVersion: ver },
              { status: "draft" },
              "chunkId"
            );
          } catch (rbErr) {
            rollbackError = rbErr;
          }
          const rollbackSucceeded = rollbackError === null;
          throw new RagIngestionError({
            message: rollbackSucceeded
              ? `Publishing '${docId}' v${ver} failed: ${errorMessage(err)}. Rollback succeeded.`
              : `CRITICAL: Publishing '${docId}' v${ver} failed: ${errorMessage(err)}. Rollback ALSO FAILED (${errorMessage(rollbackError)}).`,
            originalError: err,
            rollbackSucceeded,
            rollbackError,
            phase: "cutover",
            documentId: docId,
            version: ver,
            potentiallyInconsistent: !rollbackSucceeded,
          });
        }

        return {
          documentId: docId,
          version: ver,
          status: "active" as const,
          publishedBy: coordinatorId,
          publishedAt: nowIso,
        };
      },
      options
    );
    return result;
  });
}

export async function archiveRagDocumentVersion(
  db: any,
  scope: VerifiedRagScope,
  coordinatorId: string,
  params: { documentId: string; version?: string },
  options?: { requireTransaction?: boolean }
): Promise<{ documentId: string; archivedVersions: string[] }> {
  const callerOrgId = normalizeNonEmpty(scope.organizationId);
  const callerSiteId = normalizeNonEmpty(scope.siteId);
  if (!callerOrgId || !callerSiteId) {
    throw new RagScopeError("Verified organizationId and siteId are required to archive documents.");
  }

  const docId = normalizeNonEmpty(params.documentId);
  if (!docId) {
    throw new Error("documentId is required.");
  }

  const identityFilter = {
    documentId: docId,
    visibility: "org_policy" as const,
    organizationId: callerOrgId,
    siteId: callerSiteId,
    isDemo: Boolean(scope.isDemo),
  };
  const logicalScopeKey = buildLogicalDocumentScopeKey(identityFilter);

  return withScopeLock(logicalScopeKey, async () => {
    const { result } = await executeDocumentManagementWrite(
      db,
      async (session) => {
        const sessionOpt = session ? { session } : {};
        const docsCol = db.collection(ORG_RAG_DOCUMENTS_COLLECTION);
        const chunksCol = db.collection(ORG_RAG_CHUNKS_COLLECTION);

        const sharedExists = await docsCol
          .find({ documentId: docId, visibility: "shared_guideline" }, sessionOpt)
          .toArray();
        if (sharedExists.length > 0) {
          throw new RagReadOnlyError("Shared clinical guidelines cannot be archived.");
        }

        const targetFilter: any = {
          ...identityFilter,
          ...(params.version ? { version: params.version } : {}),
        };
        const matchingDocs = await docsCol.find(targetFilter, sessionOpt).toArray();
        if (matchingDocs.length === 0) {
          throw new RagNotFoundError(`Document '${docId}' not found in your site scope.`);
        }

        const nowIso = new Date().toISOString();
        await markMatchingStatus(
          docsCol,
          targetFilter,
          { status: "archived", updatedAt: nowIso },
          "_id",
          session
        );
        await markMatchingStatus(
          chunksCol,
          {
            ...identityFilter,
            ...(params.version ? { documentVersion: params.version } : {}),
          },
          { status: "archived" },
          "chunkId",
          session
        );

        const archivedVersions = matchingDocs.map((d: any) => String(d.version));
        await recordRagAuditEvent(
          db,
          {
            documentId: docId,
            organizationId: callerOrgId,
            siteId: callerSiteId,
            isDemo: Boolean(scope.isDemo),
            coordinatorId,
            action: "document_archived",
            version: params.version || archivedVersions[0] || "all",
          },
          session
        );

        return { documentId: docId, archivedVersions };
      },
      options
    );
    return result;
  });
}
