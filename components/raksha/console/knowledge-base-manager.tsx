"use client";

import { useCallback, useEffect, useState } from "react";

interface DocSummary {
  documentId: string;
  title: string;
  category: string;
  version: string;
  status: string;
  visibility: "shared_guideline" | "org_policy";
  organizationId: string | null;
  siteId: string | null;
  isDemo: boolean;
  isSynthetic: boolean;
  issuingOrganization: string;
  sourceReference: string;
  effectiveDate: string | null;
  publicationDate: string | null;
  publishedBy: string | null;
  publishedAt: string | null;
  updatedAt: string;
  readOnly: boolean;
  versionCount: number;
  hasDraft: boolean;
  hasActive: boolean;
}

interface DocVersion {
  documentId: string;
  title: string;
  category: string;
  version: string;
  status: string;
  visibility: "shared_guideline" | "org_policy";
  organizationId: string | null;
  siteId: string | null;
  isDemo: boolean;
  isSynthetic: boolean;
  issuingOrganization: string;
  sourceReference: string;
  effectiveDate: string | null;
  publicationDate: string | null;
  publishedBy: string | null;
  publishedAt: string | null;
  uploadedBy: string;
  updatedAt: string;
  markdownContent: string;
}

interface AuditLogEntry {
  auditId: string;
  documentId: string;
  action: string;
  version: string;
  coordinatorId: string;
  organizationId: string | null;
  siteId: string | null;
  timestamp: string;
}

function statusBadgeClass(status: string): string {
  switch (status) {
    case "active":
      return "bg-emerald-950/60 text-emerald-300 border-emerald-500/40";
    case "draft":
      return "bg-amber-950/60 text-amber-300 border-amber-500/40";
    case "superseded":
      return "bg-slate-800/70 text-slate-300 border-slate-600/40";
    case "archived":
      return "bg-rose-950/60 text-rose-300 border-rose-500/40";
    default:
      return "bg-slate-900 text-slate-300 border-slate-700";
  }
}

function bumpMinorVersion(ver: string): string {
  const parts = ver.trim().split(".");
  if (parts.length >= 2 && /^\d+$/.test(parts[parts.length - 1])) {
    const last = Number.parseInt(parts[parts.length - 1], 10) + 1;
    return [...parts.slice(0, -1), String(last)].join(".");
  }
  return `${ver}.1`;
}

function renderMarkdownBlocks(markdown: string) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  return lines.map((line, idx) => {
    const t = line.trim();
    if (!t) return <div key={idx} className="h-2" />;
    if (t.startsWith("# ")) {
      return (
        <h3 key={idx} className="font-display text-lg font-bold text-raksha-white mt-2">
          {t.slice(2)}
        </h3>
      );
    }
    if (t.startsWith("## ")) {
      return (
        <h4
          key={idx}
          className="font-sans text-sm font-semibold text-raksha-teal mt-4 border-b border-raksha-teal/20 pb-1"
        >
          {t.slice(3)}
        </h4>
      );
    }
    if (t.startsWith("### ")) {
      return (
        <h5 key={idx} className="font-sans text-xs font-semibold text-raksha-white mt-2">
          {t.slice(4)}
        </h5>
      );
    }
    if (t.startsWith("- ") || t.startsWith("* ")) {
      return (
        <li key={idx} className="ml-4 list-disc font-sans text-xs text-raksha-white/85 leading-relaxed">
          {t.slice(2)}
        </li>
      );
    }
    return (
      <p key={idx} className="font-sans text-xs text-raksha-white/85 leading-relaxed">
        {line}
      </p>
    );
  });
}

const DEFAULT_MD_TEMPLATE = `# Standard Operating Procedure Title
**Category:** Operational SOP

## SEC-1.1: Scope and Responsibilities
Describe the operational procedure for your blood-bridge coordination team.
*Keywords: coordination, escalation, sop*
`;

export default function KnowledgeBaseManager() {
  const [scope, setScope] = useState<{
    organizationId: string;
    siteId: string | null;
    isDemo: boolean;
  } | null>(null);
  const [documents, setDocuments] = useState<DocSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");

  // Selected document detail state
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detail, setDetail] = useState<{
    documentId: string;
    readOnly: boolean;
    versions: DocVersion[];
    auditLogs: AuditLogEntry[];
  } | null>(null);
  const [selectedVersion, setSelectedVersion] = useState<string>("");

  // Form modal/panel mode: "closed" | "create" | "edit_draft" | "new_version"
  const [formMode, setFormMode] = useState<"closed" | "create" | "edit_draft" | "new_version">("closed");
  const [submitting, setSubmitting] = useState(false);
  const [formState, setFormState] = useState({
    documentId: "",
    title: "",
    category: "Operational SOP",
    version: "1.0",
    sourceReference: "",
    effectiveDate: "",
    publicationDate: "",
    expectedLatestVersion: "",
    markdownContent: DEFAULT_MD_TEMPLATE,
  });

  const loadDocuments = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/rag/documents");
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Failed to load documents (${res.status})`);
      }
      setScope(data.scope);
      setDocuments(data.documents || []);
    } catch (err: any) {
      setError(err.message || "Failed to load knowledge base documents.");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDetail = useCallback(async (documentId: string) => {
    setSelectedDocId(documentId);
    setDetailLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/rag/documents/${encodeURIComponent(documentId)}`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Failed to load document detail (${res.status})`);
      }
      setDetail({
        documentId: data.documentId,
        readOnly: data.readOnly,
        versions: data.versions || [],
        auditLogs: data.auditLogs || [],
      });
      if (data.versions?.length > 0) {
        setSelectedVersion(data.versions[0].version);
      }
    } catch (err: any) {
      setError(err.message || "Failed to load document details.");
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDocuments();
  }, [loadDocuments]);

  const activeDetailVersion =
    detail?.versions.find((v) => v.version === selectedVersion) || detail?.versions[0] || null;

  const openCreateForm = () => {
    setFeedback("");
    setError("");
    setFormMode("create");
    setFormState({
      documentId: "",
      title: "",
      category: "Operational SOP",
      version: "1.0",
      sourceReference: "",
      effectiveDate: new Date().toISOString().slice(0, 10),
      publicationDate: "",
      expectedLatestVersion: "",
      markdownContent: DEFAULT_MD_TEMPLATE,
    });
  };

  const openEditDraftForm = (ver: DocVersion) => {
    setFeedback("");
    setError("");
    setFormMode("edit_draft");
    setFormState({
      documentId: ver.documentId,
      title: ver.title,
      category: ver.category,
      version: ver.version,
      sourceReference: ver.sourceReference,
      effectiveDate: ver.effectiveDate || "",
      publicationDate: ver.publicationDate || "",
      expectedLatestVersion: ver.version,
      markdownContent: ver.markdownContent,
    });
  };

  const openNewVersionForm = (ver: DocVersion) => {
    setFeedback("");
    setError("");
    setFormMode("new_version");
    setFormState({
      documentId: ver.documentId,
      title: ver.title,
      category: ver.category,
      version: bumpMinorVersion(ver.version),
      sourceReference: ver.sourceReference,
      effectiveDate: new Date().toISOString().slice(0, 10),
      publicationDate: "",
      expectedLatestVersion: detail?.versions[0]?.version || ver.version,
      markdownContent: ver.markdownContent,
    });
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    setFeedback("");
    try {
      let url = "/api/rag/documents";
      let method = "POST";
      if (formMode === "edit_draft") {
        url = `/api/rag/documents/${encodeURIComponent(formState.documentId)}`;
        method = "PUT";
      } else if (formMode === "new_version") {
        url = `/api/rag/documents/${encodeURIComponent(formState.documentId)}/versions`;
        method = "POST";
      }

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          documentId: formState.documentId.trim(),
          title: formState.title.trim(),
          category: formState.category.trim(),
          version: formState.version.trim(),
          sourceReference: formState.sourceReference.trim(),
          effectiveDate: formState.effectiveDate || null,
          publicationDate: formState.publicationDate || null,
          expectedLatestVersion: formState.expectedLatestVersion || undefined,
          markdownContent: formState.markdownContent,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Request failed (${res.status})`);
      }

      const targetDocId = data.document?.documentId || formState.documentId.trim();
      setFeedback(
        `Saved draft '${targetDocId}' v${data.document?.version || formState.version}. Drafts remain excluded from RAG until explicitly published.`
      );
      setFormMode("closed");
      await loadDocuments();
      await loadDetail(targetDocId);
    } catch (err: any) {
      setError(err.message || "Failed to save document draft.");
    } finally {
      setSubmitting(false);
    }
  };

  const handlePublish = async (docId: string, version: string) => {
    if (
      !window.confirm(
        `Publish '${docId}' v${version}? This will make it active for Coordinator RAG retrieval and supersede any prior active version.`
      )
    ) {
      return;
    }
    setSubmitting(true);
    setError("");
    setFeedback("");
    try {
      const currentActive = detail?.versions.find((v) => v.status === "active")?.version ?? null;
      const res = await fetch(`/api/rag/documents/${encodeURIComponent(docId)}/publish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version, expectedActiveVersion: currentActive }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Publish failed (${res.status})`);
      }
      setFeedback(`Published '${docId}' v${version}. Now active for RAG retrieval.`);
      await loadDocuments();
      await loadDetail(docId);
    } catch (err: any) {
      setError(err.message || "Failed to publish document.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleArchive = async (docId: string) => {
    if (
      !window.confirm(
        `Archive '${docId}'? Archived documents are excluded from RAG retrieval while preserving version and audit history.`
      )
    ) {
      return;
    }
    setSubmitting(true);
    setError("");
    setFeedback("");
    try {
      const res = await fetch(`/api/rag/documents/${encodeURIComponent(docId)}/archive`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Archive failed (${res.status})`);
      }
      setFeedback(`Archived '${docId}'. Excluded from RAG retrieval.`);
      await loadDocuments();
      await loadDetail(docId);
    } catch (err: any) {
      setError(err.message || "Failed to archive document.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Scope Banner */}
      <div className="flex flex-wrap items-center justify-between gap-4 border border-raksha-wine/30 bg-raksha-slate/40 p-5">
        <div>
          <span className="font-sans text-[0.68rem] uppercase tracking-[0.18em] text-raksha-teal">
            Organizational RAG Knowledge Base
          </span>
          <h2 className="mt-1 font-display text-xl font-bold text-raksha-white">
            Document Management &amp; Version Governance
          </h2>
          <p className="mt-1 font-sans text-xs text-raksha-muted">
            Manage site-scoped Markdown SOPs. Only explicitly published{" "}
            <span className="text-emerald-300 font-medium">active</span> documents are retrieved by the
            Guidelines Assistant; drafts remain isolated until approved.
          </p>
          {scope && (
            <div className="mt-2 flex flex-wrap gap-2 text-[11px] font-sans">
              <span className="border border-raksha-teal/40 bg-raksha-teal/10 px-2 py-0.5 text-raksha-teal">
                Org: {scope.organizationId}
              </span>
              <span className="border border-raksha-teal/40 bg-raksha-teal/10 px-2 py-0.5 text-raksha-teal">
                Site: {scope.siteId || "Unspecified"}
              </span>
              {scope.isDemo && (
                <span className="border border-amber-500/40 bg-amber-950/50 px-2 py-0.5 text-amber-300">
                  DEMO SCOPE — SYNTHETIC SOPs ONLY
                </span>
              )}
            </div>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={loadDocuments}
            disabled={loading}
            className="border border-raksha-muted/40 px-3 py-2 font-sans text-xs text-raksha-white/80 hover:border-raksha-teal hover:text-raksha-teal transition-colors"
          >
            Refresh
          </button>
          <button
            onClick={openCreateForm}
            className="bg-raksha-teal px-4 py-2 font-sans text-xs font-semibold text-raksha-navy hover:bg-raksha-teal/90 transition-colors"
          >
            + New Markdown SOP
          </button>
        </div>
      </div>

      {error && (
        <div className="border border-rose-500/50 bg-rose-950/40 p-3 font-sans text-xs text-rose-200">
          {error}
        </div>
      )}
      {feedback && (
        <div className="border border-emerald-500/50 bg-emerald-950/40 p-3 font-sans text-xs text-emerald-200">
          {feedback}
        </div>
      )}

      {/* Create / Edit Draft / New Version Form */}
      {formMode !== "closed" && (
        <form
          onSubmit={handleSaveForm}
          className="space-y-4 border border-raksha-teal/40 bg-raksha-slate/60 p-5"
        >
          <div className="flex items-center justify-between border-b border-raksha-muted/20 pb-3">
            <h3 className="font-display text-base font-bold text-raksha-white">
              {formMode === "create"
                ? "Create New Organizational SOP (Draft)"
                : formMode === "edit_draft"
                  ? `Edit Draft: ${formState.documentId} v${formState.version}`
                  : `Create New Version for ${formState.documentId} (Draft)`}
            </h3>
            <button
              type="button"
              onClick={() => setFormMode("closed")}
              className="font-sans text-xs text-raksha-muted hover:text-raksha-white"
            >
              Cancel
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label className="block font-sans text-[11px] uppercase tracking-wider text-raksha-muted mb-1">
                Document ID *
              </label>
              <input
                required
                disabled={formMode !== "create"}
                value={formState.documentId}
                onChange={(e) => setFormState({ ...formState, documentId: e.target.value })}
                placeholder="ORG-SOP-ESCALATION-01"
                className="w-full border border-raksha-muted/30 bg-raksha-navy/70 px-3 py-2 font-sans text-xs text-raksha-white disabled:opacity-60"
              />
            </div>
            <div>
              <label className="block font-sans text-[11px] uppercase tracking-wider text-raksha-muted mb-1">
                Title *
              </label>
              <input
                required
                value={formState.title}
                onChange={(e) => setFormState({ ...formState, title: e.target.value })}
                placeholder="Donor Escalation Policy"
                className="w-full border border-raksha-muted/30 bg-raksha-navy/70 px-3 py-2 font-sans text-xs text-raksha-white"
              />
            </div>
            <div>
              <label className="block font-sans text-[11px] uppercase tracking-wider text-raksha-muted mb-1">
                Category *
              </label>
              <input
                required
                value={formState.category}
                onChange={(e) => setFormState({ ...formState, category: e.target.value })}
                className="w-full border border-raksha-muted/30 bg-raksha-navy/70 px-3 py-2 font-sans text-xs text-raksha-white"
              />
            </div>
            <div>
              <label className="block font-sans text-[11px] uppercase tracking-wider text-raksha-muted mb-1">
                Version *
              </label>
              <input
                required
                disabled={formMode === "edit_draft"}
                value={formState.version}
                onChange={(e) => setFormState({ ...formState, version: e.target.value })}
                placeholder="1.0"
                className="w-full border border-raksha-muted/30 bg-raksha-navy/70 px-3 py-2 font-sans text-xs text-raksha-white disabled:opacity-60"
              />
            </div>
            <div>
              <label className="block font-sans text-[11px] uppercase tracking-wider text-raksha-muted mb-1">
                Source Reference
              </label>
              <input
                value={formState.sourceReference}
                onChange={(e) => setFormState({ ...formState, sourceReference: e.target.value })}
                placeholder="internal/sop-escalation.md"
                className="w-full border border-raksha-muted/30 bg-raksha-navy/70 px-3 py-2 font-sans text-xs text-raksha-white"
              />
            </div>
            <div>
              <label className="block font-sans text-[11px] uppercase tracking-wider text-raksha-muted mb-1">
                Effective Date
              </label>
              <input
                type="date"
                value={formState.effectiveDate}
                onChange={(e) => setFormState({ ...formState, effectiveDate: e.target.value })}
                className="w-full border border-raksha-muted/30 bg-raksha-navy/70 px-3 py-2 font-sans text-xs text-raksha-white"
              />
            </div>
          </div>

          <div>
            <label className="block font-sans text-[11px] uppercase tracking-wider text-raksha-muted mb-1">
              Markdown Content * (Must include `# Title` and `## Section: Heading` blocks)
            </label>
            <textarea
              required
              rows={10}
              value={formState.markdownContent}
              onChange={(e) => setFormState({ ...formState, markdownContent: e.target.value })}
              className="w-full border border-raksha-muted/30 bg-raksha-navy/80 p-3 font-mono text-xs text-raksha-white"
            />
          </div>

          <div className="flex items-center justify-between gap-4">
            <span className="font-sans text-[11px] text-raksha-muted">
              Scope locked to {scope?.organizationId} / {scope?.siteId}
              {scope?.isDemo ? " (Synthetic Demo)" : ""}. Saved as draft — publish separately.
            </span>
            <button
              type="submit"
              disabled={submitting}
              className="bg-amber-500 px-4 py-2 font-sans text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
            >
              {submitting ? "Saving Draft..." : "Save as Draft"}
            </button>
          </div>
        </form>
      )}

      {/* Main Split View: Listing + Details */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Document Listing */}
        <div className="lg:col-span-5 space-y-3">
          <h3 className="font-sans text-xs uppercase tracking-wider text-raksha-muted">
            Authorized Documents ({documents.length})
          </h3>
          {loading ? (
            <div className="border border-raksha-muted/20 p-6 font-sans text-xs text-raksha-muted">
              Loading knowledge base documents...
            </div>
          ) : documents.length === 0 ? (
            <div className="border border-raksha-muted/20 p-6 font-sans text-xs text-raksha-muted">
              No documents found in your organization/site scope.
            </div>
          ) : (
            <div className="space-y-2">
              {documents.map((doc) => {
                const isSelected = selectedDocId === doc.documentId;
                return (
                  <button
                    key={`${doc.documentId}_${doc.siteId || "global"}_${doc.visibility}`}
                    onClick={() => loadDetail(doc.documentId)}
                    className={`w-full text-left border p-3.5 transition-colors ${
                      isSelected
                        ? "border-raksha-teal bg-raksha-teal/10"
                        : "border-raksha-muted/20 bg-raksha-slate/40 hover:border-raksha-muted/50"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-sans text-sm font-semibold text-raksha-white">
                          {doc.title}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-raksha-muted">
                          {doc.documentId} • v{doc.version}
                        </div>
                      </div>
                      <span
                        className={`shrink-0 border px-2 py-0.5 font-sans text-[10px] uppercase ${statusBadgeClass(
                          doc.status
                        )}`}
                      >
                        {doc.status}
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5 font-sans text-[10px]">
                      <span className="border border-raksha-muted/30 px-1.5 py-0.5 text-raksha-muted">
                        {doc.category}
                      </span>
                      <span className="border border-raksha-muted/30 px-1.5 py-0.5 text-raksha-muted">
                        {doc.visibility === "shared_guideline"
                          ? "Shared Guideline (Read-Only)"
                          : `${doc.organizationId} / ${doc.siteId || "Org-Wide"}`}
                      </span>
                      {doc.isSynthetic && (
                        <span className="border border-amber-500/40 bg-amber-950/40 px-1.5 py-0.5 text-amber-300">
                          Synthetic
                        </span>
                      )}
                      {doc.hasDraft && doc.status !== "draft" && (
                        <span className="border border-amber-500/40 px-1.5 py-0.5 text-amber-300">
                          Has Draft
                        </span>
                      )}
                    </div>
                    <div className="mt-2 font-sans text-[10px] text-raksha-muted">
                      Updated: {doc.updatedAt ? new Date(doc.updatedAt).toLocaleString() : "—"}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Document Details */}
        <div className="lg:col-span-7">
          {!selectedDocId ? (
            <div className="border border-raksha-muted/20 bg-raksha-slate/30 p-8 text-center font-sans text-xs text-raksha-muted">
              Select a document from the list to inspect its Markdown content, provenance, version
              history, and publishing controls.
            </div>
          ) : detailLoading ? (
            <div className="border border-raksha-muted/20 bg-raksha-slate/30 p-8 font-sans text-xs text-raksha-muted">
              Loading document details...
            </div>
          ) : detail && activeDetailVersion ? (
            <div className="space-y-4 border border-raksha-muted/20 bg-raksha-slate/40 p-5">
              {/* Top Metadata & Actions */}
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-raksha-muted/20 pb-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-display text-lg font-bold text-raksha-white">
                      {activeDetailVersion.title}
                    </h3>
                    <span
                      className={`border px-2 py-0.5 font-sans text-[10px] uppercase ${statusBadgeClass(
                        activeDetailVersion.status
                      )}`}
                    >
                      {activeDetailVersion.status}
                    </span>
                    {activeDetailVersion.isSynthetic && (
                      <span className="border border-amber-500/40 bg-amber-950/40 px-2 py-0.5 font-sans text-[10px] text-amber-300">
                        SYNTHETIC DATA
                      </span>
                    )}
                  </div>
                  <div className="mt-1 font-sans text-xs text-raksha-muted">
                    {activeDetailVersion.documentId} • v{activeDetailVersion.version} •{" "}
                    {activeDetailVersion.issuingOrganization}
                  </div>
                  <div className="mt-1 font-sans text-[11px] text-raksha-muted">
                    Source: {activeDetailVersion.sourceReference} • Effective:{" "}
                    {activeDetailVersion.effectiveDate || "—"} • Published:{" "}
                    {activeDetailVersion.publishedAt
                      ? `${new Date(activeDetailVersion.publishedAt).toLocaleString()} by ${
                          activeDetailVersion.publishedBy || "coordinator"
                        }`
                      : "Not yet published"}
                  </div>
                </div>

                {!detail.readOnly ? (
                  <div className="flex flex-wrap gap-2">
                    {activeDetailVersion.status === "draft" && (
                      <>
                        <button
                          onClick={() => openEditDraftForm(activeDetailVersion)}
                          disabled={submitting}
                          className="border border-amber-500/50 px-3 py-1.5 font-sans text-xs text-amber-300 hover:bg-amber-950/40"
                        >
                          Edit Draft
                        </button>
                        <button
                          onClick={() =>
                            handlePublish(activeDetailVersion.documentId, activeDetailVersion.version)
                          }
                          disabled={submitting}
                          className="bg-emerald-600 px-3 py-1.5 font-sans text-xs font-semibold text-white hover:bg-emerald-500"
                        >
                          Publish Version
                        </button>
                      </>
                    )}
                    <button
                      onClick={() => openNewVersionForm(activeDetailVersion)}
                      disabled={submitting}
                      className="border border-raksha-teal/50 px-3 py-1.5 font-sans text-xs text-raksha-teal hover:bg-raksha-teal/10"
                    >
                      New Version
                    </button>
                    {activeDetailVersion.status !== "archived" && (
                      <button
                        onClick={() => handleArchive(detail.documentId)}
                        disabled={submitting}
                        className="border border-rose-500/40 px-3 py-1.5 font-sans text-xs text-rose-300 hover:bg-rose-950/40"
                      >
                        Archive
                      </button>
                    )}
                  </div>
                ) : (
                  <span className="border border-raksha-muted/30 px-2.5 py-1 font-sans text-[11px] text-raksha-muted">
                    Read-Only Reference
                  </span>
                )}
              </div>

              {/* Version Selector */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-sans text-[11px] uppercase tracking-wider text-raksha-muted">
                  Versions:
                </span>
                {detail.versions.map((v) => (
                  <button
                    key={v.version}
                    onClick={() => setSelectedVersion(v.version)}
                    className={`border px-2.5 py-1 font-mono text-[11px] ${
                      v.version === activeDetailVersion.version
                        ? "border-raksha-teal bg-raksha-teal/20 text-raksha-white"
                        : "border-raksha-muted/30 text-raksha-muted hover:text-raksha-white"
                    }`}
                  >
                    v{v.version} ({v.status})
                  </button>
                ))}
              </div>

              {/* Rendered Markdown */}
              <div className="border border-raksha-muted/20 bg-raksha-navy/60 p-4 max-h-80 overflow-y-auto">
                {renderMarkdownBlocks(activeDetailVersion.markdownContent || "")}
              </div>

              {/* Audit History */}
              <div>
                <h4 className="font-sans text-xs uppercase tracking-wider text-raksha-muted mb-2">
                  Audit Trail ({detail.auditLogs.length})
                </h4>
                {detail.auditLogs.length === 0 ? (
                  <p className="font-sans text-xs text-raksha-muted">
                    No management audit events recorded for this document yet.
                  </p>
                ) : (
                  <div className="space-y-1 max-h-40 overflow-y-auto">
                    {detail.auditLogs.map((log) => (
                      <div
                        key={log.auditId}
                        className="flex flex-wrap items-center justify-between gap-2 border border-raksha-muted/15 bg-raksha-navy/40 px-3 py-1.5 font-sans text-[11px]"
                      >
                        <span className="text-raksha-white">
                          <span className="font-semibold text-raksha-teal">{log.action}</span> • v
                          {log.version} • by {log.coordinatorId}
                        </span>
                        <span className="text-raksha-muted">
                          {new Date(log.timestamp).toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
