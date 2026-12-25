"use client";

import React, { useCallback, useEffect, useState } from "react";

interface PreLabFormState {
  preLabOutcome: "CLEARED" | "HOLD" | "INCOMPATIBLE";
  aboConfirmed: string;
  antibodyScreen: "NEGATIVE" | "POSITIVE" | "INDETERMINATE";
  crossmatchStatus: "COMPATIBLE" | "INCOMPATIBLE" | "PENDING";
  unitId: string;
  findingsSummary: string;
  syntheticPdfBase64?: string;
  fileName?: string;
}

export interface LabWorkspaceUser {
  userId?: string;
  role?: string;
  name?: string;
  email?: string;
  organizationId?: string | null;
  siteId?: string | null;
  isSynthetic?: boolean;
  isDemo?: boolean;
}

interface LabWorkspaceProps {
  mode?: "platform" | "demo";
  user?: LabWorkspaceUser | null;
}

export function LabWorkspace({ mode = "platform", user }: LabWorkspaceProps) {
  const [requests, setRequests] = useState<any[]>([]);
  const [reportsByRequest, setReportsByRequest] = useState<Record<string, any[]>>({});
  const [formsByDonorKey, setFormsByDonorKey] = useState<Record<string, PreLabFormState>>({});
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const isSimulatedWorkspace = mode === "demo" || Boolean(user?.isDemo) || Boolean(user?.isSynthetic);

  const loadRequests = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/coordination/requests", {
        cache: "no-store",
        credentials: "same-origin",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setError(data?.error || `Failed to load laboratory queue (HTTP ${res.status})`);
        return;
      }
      const reqList = data.requests || [];
      setRequests(reqList);

      const preLabTargets = reqList.filter((r: any) =>
        ["PARTIALLY_ACCEPTED", "ACCEPTED_FULFILLED", "ESCALATED", "COMPLETED"].includes(r.status)
      );
      const reportEntries = await Promise.all(
        preLabTargets.map(async (r: any) => {
          try {
            const rRes = await fetch(
              `/api/coordination/requests/${encodeURIComponent(r.requestId)}/pre-lab`,
              { cache: "no-store", credentials: "same-origin" }
            );
            const rData = await rRes.json().catch(() => ({}));
            return [r.requestId, rRes.ok && rData?.success ? rData.reports || [] : []] as const;
          } catch {
            return [r.requestId, []] as const;
          }
        })
      );
      setReportsByRequest(Object.fromEntries(reportEntries));
    } catch (err: any) {
      setError(err?.message || "Network error loading laboratory queue");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRequests();
  }, [loadRequests]);

  const runAction = async (
    label: string,
    url: string,
    body: unknown,
    confirmText?: string
  ) => {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusyAction(label);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        setError(data?.error || `${label} failed (HTTP ${res.status})`);
        return;
      }
      setNotice(data?.message || `${label} recorded.`);
      await loadRequests();
    } catch (err: any) {
      setError(err?.message || `${label} failed`);
    } finally {
      setBusyAction(null);
    }
  };

  const getFormForCandidate = (req: any, donor: any): PreLabFormState => {
    const key = `${req.requestId}::${donor.donorId}`;
    return (
      formsByDonorKey[key] || {
        preLabOutcome: "CLEARED",
        aboConfirmed: donor.bloodGroup || req.input?.bloodGroup || "O+",
        antibodyScreen: "NEGATIVE",
        crossmatchStatus: "COMPATIBLE",
        unitId: "",
        findingsSummary: "ABO/RhD confirmation and pre-lab compatibility screen passed.",
      }
    );
  };

  const updateFormForCandidate = (key: string, patch: Partial<PreLabFormState>, base: PreLabFormState) => {
    setFormsByDonorKey((prev) => ({
      ...prev,
      [key]: { ...base, ...prev[key], ...patch },
    }));
  };

  const handlePdfUpload = (key: string, base: PreLabFormState, file: File | null) => {
    if (!file) {
      updateFormForCandidate(key, { syntheticPdfBase64: undefined, fileName: undefined }, base);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      updateFormForCandidate(key, { syntheticPdfBase64: result, fileName: file.name }, base);
    };
    reader.readAsDataURL(file);
  };

  const preLabRows = requests.flatMap((req) => {
    if (!["PARTIALLY_ACCEPTED", "ACCEPTED_FULFILLED", "ESCALATED"].includes(req.status)) {
      return [];
    }
    const acceptedDonors = (req.candidates || []).filter((c: any) => c.responseStatus === "ACCEPTED");
    const reports = reportsByRequest[req.requestId] || [];
    return acceptedDonors.map((donor: any) => ({
      req,
      donor,
      reports: reports.filter((rp: any) => rp.donorId === donor.donorId),
    }));
  });

  const unitRows = requests.flatMap((req) => {
    const events = req.clinicalEvents || [];
    const donations = events.filter((e: any) => e.type === "DONATION");
    return donations.map((don: any) => {
      const crossmatch = events.find(
        (e: any) => e.type === "CROSSMATCH" && e.unitId === don.unitId
      );
      const authorization = events.find(
        (e: any) => e.type === "UNIT_AUTHORIZED" && e.unitId === don.unitId
      );
      return {
        requestId: req.requestId,
        requestStatus: req.status,
        bloodGroup: req.input?.bloodGroup,
        unitId: don.unitId,
        donorId: don.donorId,
        crossmatch,
        authorization,
      };
    });
  });

  return (
    <div className="space-y-6">
      {isSimulatedWorkspace ? (
        <div className="border border-amber-400/40 bg-amber-950/20 rounded-xl px-4 py-3 text-xs text-amber-100">
          <strong>SYNTHETIC LABORATORY WORKSPACE:</strong> Scoped to{" "}
          <code>
            {user?.organizationId || "ORG-SANDBOX-HYD"} / {user?.siteId || "SITE-SANDBOX-01"}
          </code>
          . All pre-lab reports, synthetic PDFs, crossmatch compatibility results, and release
          authorizations displayed here are isolated synthetic records.
        </div>
      ) : (
        <div className="border border-teal-500/35 bg-teal-950/20 rounded-xl px-4 py-3 text-xs text-teal-100">
          <strong>SCOPED LABORATORY WORKSPACE:</strong> Assigned requests and reports are restricted
          to organization{" "}
          <code>
            {user?.organizationId || "ORG"} / {user?.siteId || "SITE"}
          </code>
          . Submitted pre-lab reports route strictly to the assigned coordinator.
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-white">
            Pre-Lab Reports &amp; C3 Crossmatch Authorization
          </h2>
          <p className="text-sm text-slate-300 mt-0.5">
            Submit pre-lab results and synthetic PDFs for accepted donors in your assigned scope.
            Reports notify only the assigned coordinator.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadRequests()}
          disabled={loading || Boolean(busyAction)}
          className="px-3.5 py-2 rounded-lg border border-slate-700 text-xs sm:text-sm font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
        >
          Refresh Lab Queue
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-500/50 bg-red-950/40 p-3.5 text-sm text-red-200"
        >
          {error}
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="rounded-lg border border-teal-500/50 bg-teal-950/40 p-3.5 text-sm text-teal-200"
        >
          {notice}
        </div>
      )}

      {/* Pre-Lab Result & Synthetic PDF Submission */}
      <section className="space-y-3">
        <h3 className="text-sm sm:text-base font-bold text-teal-200 uppercase tracking-wider">
          1. Pre-Lab Result &amp; Synthetic PDF Submission (Notifies Assigned Coordinator Only)
        </h3>
        {loading ? (
          <div className="border border-slate-800 bg-[#0B1626] rounded-xl p-6 text-sm text-slate-300">
            Loading accepted donor pre-lab queue...
          </div>
        ) : preLabRows.length === 0 ? (
          <div className="border border-slate-800 bg-[#0B1626] rounded-xl p-5 text-sm text-slate-300">
            No accepted donor requests awaiting pre-lab result submission in your organization scope
            yet. Once a donor accepts an outreach invitation in the Donor Dashboard, the request
            appears here.
          </div>
        ) : (
          <div className="space-y-4">
            {preLabRows.map(({ req, donor, reports }) => {
              const key = `${req.requestId}::${donor.donorId}`;
              const form = getFormForCandidate(req, donor);
              return (
                <article
                  key={key}
                  className="border border-slate-800 bg-[#0B1626] rounded-xl p-5 space-y-4 text-sm"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-mono text-base font-bold text-white">{req.requestId}</span>{" "}
                      ·{" "}
                      <span className="text-slate-200">
                        Accepted Donor: <code>{donor.donorId}</code> ({donor.bloodGroup})
                      </span>
                      <div className="text-xs sm:text-sm text-slate-300 mt-1">
                        Assigned Coordinator to Notify:{" "}
                        <code className="text-teal-300">
                          {req.assignedCoordinatorId || "None Assigned"}
                        </code>{" "}
                        · Org/Site:{" "}
                        <code>
                          {req.organizationId || user?.organizationId || "UNSCOPED"} /{" "}
                          {req.siteId || user?.siteId || "UNSCOPED"}
                        </code>
                      </div>
                    </div>
                    <span className="px-2.5 py-1 rounded bg-teal-500/20 text-teal-200 text-xs font-semibold">
                      {req.status}
                    </span>
                  </div>

                  <div className="rounded-lg border border-teal-500/35 bg-[#07111E] px-3.5 py-2.5 text-xs sm:text-sm text-slate-100">
                    <strong className="text-teal-300 uppercase tracking-wider text-xs mr-2">
                      Next Action:
                    </strong>
                    {reports.length === 0 ? (
                      <span>
                        Review values below and click{" "}
                        <strong>Submit Pre-Lab Result &amp; Synthetic PDF</strong> to notify{" "}
                        <code>{req.assignedCoordinatorId || "the assigned coordinator"}</code>.
                      </span>
                    ) : (
                      <span>
                        Pre-lab report submitted. Open the synthetic PDF below or switch to the{" "}
                        <strong>Coordinator Console</strong> (`/console`) to review it and record a
                        coordinator decision (PROCEED / HOLD / REJECT).
                      </span>
                    )}
                  </div>

                  {reports.length > 0 && (
                    <div className="space-y-2 border-t border-slate-800 pt-2">
                      {reports.map((rp: any) => (
                        <div
                          key={rp.reportId}
                          className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-700 bg-[#07111E] p-2.5"
                        >
                          <div>
                            <span className="font-mono font-semibold text-white">{rp.reportId}</span>{" "}
                            · Outcome: <strong>{rp.preLabOutcome}</strong> · Screen:{" "}
                            <strong>{rp.antibodyScreen}</strong> · Decision:{" "}
                            <strong>
                              {rp.coordinatorDecision?.decision || "Pending Assigned Coordinator"}
                            </strong>
                          </div>
                          {rp.syntheticPdf?.downloadUrl && (
                            <a
                              href={rp.syntheticPdf.downloadUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="px-2.5 py-1 rounded border border-cyan-500/50 text-cyan-200 font-semibold"
                            >
                              View Synthetic PDF
                            </a>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {reports.length === 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-slate-800">
                      <div>
                        <label className="block text-slate-400 mb-1">Pre-Lab Outcome</label>
                        <select
                          value={form.preLabOutcome}
                          onChange={(e) =>
                            updateFormForCandidate(
                              key,
                              { preLabOutcome: e.target.value as PreLabFormState["preLabOutcome"] },
                              form
                            )
                          }
                          className="w-full rounded border border-slate-700 bg-[#07111E] px-2.5 py-1.5 text-white"
                        >
                          <option value="CLEARED">CLEARED</option>
                          <option value="HOLD">HOLD</option>
                          <option value="INCOMPATIBLE">INCOMPATIBLE</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-slate-400 mb-1">ABO/Rh Confirmed</label>
                        <input
                          type="text"
                          value={form.aboConfirmed}
                          onChange={(e) =>
                            updateFormForCandidate(key, { aboConfirmed: e.target.value }, form)
                          }
                          className="w-full rounded border border-slate-700 bg-[#07111E] px-2.5 py-1.5 text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-slate-400 mb-1">Antibody Screen</label>
                        <select
                          value={form.antibodyScreen}
                          onChange={(e) =>
                            updateFormForCandidate(
                              key,
                              { antibodyScreen: e.target.value as PreLabFormState["antibodyScreen"] },
                              form
                            )
                          }
                          className="w-full rounded border border-slate-700 bg-[#07111E] px-2.5 py-1.5 text-white"
                        >
                          <option value="NEGATIVE">NEGATIVE</option>
                          <option value="POSITIVE">POSITIVE</option>
                          <option value="INDETERMINATE">INDETERMINATE</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-slate-400 mb-1">Crossmatch Status</label>
                        <select
                          value={form.crossmatchStatus}
                          onChange={(e) =>
                            updateFormForCandidate(
                              key,
                              {
                                crossmatchStatus: e.target.value as PreLabFormState["crossmatchStatus"],
                              },
                              form
                            )
                          }
                          className="w-full rounded border border-slate-700 bg-[#07111E] px-2.5 py-1.5 text-white"
                        >
                          <option value="COMPATIBLE">COMPATIBLE</option>
                          <option value="PENDING">PENDING</option>
                          <option value="INCOMPATIBLE">INCOMPATIBLE</option>
                        </select>
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-slate-400 mb-1">Findings Summary</label>
                        <input
                          type="text"
                          value={form.findingsSummary}
                          onChange={(e) =>
                            updateFormForCandidate(key, { findingsSummary: e.target.value }, form)
                          }
                          className="w-full rounded border border-slate-700 bg-[#07111E] px-2.5 py-1.5 text-white"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-slate-400 mb-1">
                          Optional Synthetic PDF Upload (leave blank to auto-generate valid PDF)
                        </label>
                        <input
                          type="file"
                          accept="application/pdf,.pdf"
                          onChange={(e) =>
                            handlePdfUpload(key, form, e.target.files?.[0] || null)
                          }
                          className="w-full text-slate-300"
                        />
                      </div>
                      <div className="sm:col-span-2 lg:col-span-4">
                        <button
                          type="button"
                          disabled={Boolean(busyAction)}
                          onClick={() =>
                            void runAction(
                              "Submit Pre-Lab Result & PDF",
                              `/api/coordination/requests/${encodeURIComponent(req.requestId)}/pre-lab`,
                              {
                                donorId: donor.donorId,
                                preLabOutcome: form.preLabOutcome,
                                aboConfirmed: form.aboConfirmed,
                                antibodyScreen: form.antibodyScreen,
                                crossmatchStatus: form.crossmatchStatus,
                                unitId: form.unitId || undefined,
                                findingsSummary: form.findingsSummary,
                                ...(form.syntheticPdfBase64
                                  ? {
                                      syntheticPdfBase64: form.syntheticPdfBase64,
                                      fileName: form.fileName,
                                    }
                                  : {}),
                              }
                            )
                          }
                          className="px-4 py-2.5 rounded-lg bg-[#2CA8A0] text-[#07111E] text-sm font-semibold hover:opacity-90 disabled:opacity-40 cursor-pointer"
                        >
                          Submit Pre-Lab Result &amp; Synthetic PDF
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Existing C3 Unit Crossmatch & Authorization Table */}
      <section className="space-y-3">
        <h3 className="text-sm font-bold text-slate-200 uppercase tracking-wider">
          2. C3 Crossmatch &amp; Unit Authorization
        </h3>
        {loading ? (
          <div className="border border-slate-800 bg-[#0B1626] rounded-xl p-6 text-sm text-slate-300">
            Loading laboratory units...
          </div>
        ) : unitRows.length === 0 ? (
          <div className="border border-slate-800 bg-[#0B1626] rounded-xl p-6 text-sm text-slate-300">
            No collected blood units awaiting C3 crossmatch processing yet. Pre-lab reports above
            can be submitted immediately after donor acceptance.
          </div>
        ) : (
          <div className="overflow-x-auto border border-slate-800 bg-[#0B1626] rounded-xl">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-[#07111E] text-slate-300">
                <tr>
                  <th className="px-4 py-3">Unit ID</th>
                  <th className="px-4 py-3">Request / Group</th>
                  <th className="px-4 py-3">Crossmatch Status</th>
                  <th className="px-4 py-3">Authorization Status</th>
                  <th className="px-4 py-3">C3 Lab Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {unitRows.map((row) => {
                  const isClosed =
                    row.requestStatus === "COMPLETED" || row.requestStatus === "CANCELLED";
                  const isCompatible = row.crossmatch?.compatible === true;
                  const crossmatchLabel = row.crossmatch
                    ? isCompatible
                      ? "COMPATIBLE"
                      : "INCOMPATIBLE"
                    : null;
                  const canCrossmatch = !row.crossmatch && !isClosed;
                  const canAuthorize = isCompatible && !row.authorization && !isClosed;

                  return (
                    <tr key={`${row.requestId}-${row.unitId}`}>
                      <td className="px-4 py-3 font-mono font-semibold text-white">
                        {row.unitId}
                        {isSimulatedWorkspace && (
                          <div className="text-[11px] font-sans text-amber-300">SYNTHETIC UNIT</div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-mono">{row.requestId}</div>
                        <div className="text-slate-400">
                          {row.bloodGroup} · {row.requestStatus}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        {crossmatchLabel ? (
                          <span
                            className={`px-2 py-0.5 rounded font-semibold ${
                              isCompatible
                                ? "bg-teal-500/20 text-teal-200"
                                : "bg-red-500/20 text-red-200"
                            }`}
                          >
                            {crossmatchLabel}
                          </span>
                        ) : (
                          <span className="text-slate-400">PENDING</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {row.authorization ? (
                          <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-200 font-semibold">
                            AUTHORIZED
                          </span>
                        ) : (
                          <span className="text-slate-400">PENDING</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              void runAction(
                                "Record Crossmatch COMPATIBLE",
                                `/api/coordination/requests/${encodeURIComponent(row.requestId)}/crossmatch`,
                                {
                                  unitId: row.unitId,
                                  compatible: true,
                                  notes: "Pre-transfusion crossmatch recorded via Laboratory Portal",
                                },
                                `Record COMPATIBLE crossmatch for ${row.unitId}?`
                              )
                            }
                            disabled={!canCrossmatch || Boolean(busyAction)}
                            className="px-2.5 py-1 rounded bg-[#2CA8A0] text-[#07111E] font-semibold disabled:opacity-40 cursor-pointer"
                          >
                            Crossmatch Compatible
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void runAction(
                                "Authorize Unit",
                                `/api/coordination/requests/${encodeURIComponent(row.requestId)}/authorize-unit`,
                                { unitId: row.unitId },
                                `Authorize unit ${row.unitId} for release?`
                              )
                            }
                            disabled={!canAuthorize || Boolean(busyAction)}
                            className="px-2.5 py-1 rounded border border-emerald-400/50 text-emerald-200 font-semibold disabled:opacity-40 cursor-pointer"
                          >
                            Authorize Unit
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
