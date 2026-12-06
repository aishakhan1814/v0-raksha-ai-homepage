"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  DemoWorkspaceShell,
  WorkflowProgressBar,
} from "../../../components/demo/demo-workspace-shell";

function CoordinatorWorkspaceContent() {
  const [requests, setRequests] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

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
        setError(data?.error || `Failed to load demo requests (HTTP ${res.status})`);
        return;
      }
      setRequests(data.requests || []);
    } catch (err: any) {
      setError(err?.message || "Network error loading requests");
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
      setNotice(data?.message || `${label} succeeded.`);
      await loadRequests();
    } catch (err: any) {
      setError(err?.message || `${label} failed`);
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-bold">Blood Request Queue & C1 Coordination</h2>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => void loadRequests()}
            disabled={loading || Boolean(busyAction)}
            className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs font-semibold hover:bg-slate-800 disabled:opacity-50"
          >
            Refresh Queue
          </button>
          <button
            onClick={() =>
              void runAction(
                "Reset Demo Request",
                "/api/demo/prepare-walkthrough",
                {},
                "Reset completed demo request REQ-DEMO-C1C4-001 back to ACCEPTED_FULFILLED for another demonstration?"
              )
            }
            disabled={Boolean(busyAction)}
            className="px-3 py-1.5 rounded-lg border border-amber-400/50 bg-amber-950/30 text-amber-200 text-xs font-semibold hover:bg-amber-900/40 disabled:opacity-50"
          >
            Reset Completed Demo Request
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-500/50 bg-red-950/40 p-3 text-xs text-red-200"
        >
          {error}
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="rounded-lg border border-teal-500/50 bg-teal-950/40 p-3 text-xs text-teal-200"
        >
          {notice}
        </div>
      )}

      {loading ? (
        <div className="border border-slate-800 bg-[#0B1626] rounded-xl p-6 text-sm text-slate-300">
          Loading demo request queue...
        </div>
      ) : requests.length === 0 ? (
        <div className="border border-slate-800 bg-[#0B1626] rounded-xl p-6 text-sm text-slate-300">
          No demo requests found in <code>raksha_demo</code>.
        </div>
      ) : (
        <div className="space-y-4">
          {requests.map((req) => {
            const units = (req.clinicalEvents || []).filter((e: any) => e.type === "DONATION");
            const authorizedUnits = (req.clinicalEvents || []).filter(
              (e: any) => e.type === "UNIT_AUTHORIZED"
            );
            const canClaim = req.status !== "COMPLETED" && req.status !== "CANCELLED";
            const canMatch = req.status === "CREATED";
            const canComplete =
              (req.status === "ACCEPTED_FULFILLED" || req.status === "ESCALATED") &&
              authorizedUnits.length > 0;

            return (
              <article
                key={req.requestId}
                className="border border-slate-800 bg-[#0B1626] rounded-xl p-5 space-y-4"
              >
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-bold text-white">
                        {req.requestId}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-teal-500/20 text-teal-200 text-xs font-semibold">
                        {req.status}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-200 text-xs font-semibold">
                        SIMULATED
                      </span>
                    </div>
                    <p className="text-xs text-slate-300 mt-1">
                      Patient: <strong>{req.input?.patientName}</strong> ({req.input?.patientId}) ·
                      Blood Group: <strong>{req.input?.bloodGroup}</strong> · Units:{" "}
                      {req.input?.unitsRequired || 1}
                    </p>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Org/Site:{" "}
                      <code>
                        {req.organizationId || req.orgId || "ORG-DEMO-LOCAL"} /{" "}
                        {req.siteId || "SITE-DEMO-01"}
                      </code>{" "}
                      · Assigned Coordinator:{" "}
                      <code>{req.assignedCoordinatorId || "Unassigned"}</code>
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={() =>
                        void runAction(
                          "C1 Assign Coordinator",
                          `/api/coordination/requests/${req.requestId}/assign`,
                          {},
                          `Claim request ${req.requestId} as Demo Coordinator?`
                        )
                      }
                      disabled={!canClaim || Boolean(busyAction)}
                      className="px-3 py-1.5 rounded-lg bg-[#2CA8A0] text-[#07111E] text-xs font-semibold disabled:opacity-40"
                    >
                      {req.assignedCoordinatorId ? "C1: Claimed" : "C1: Claim Request"}
                    </button>

                    {canMatch && (
                      <button
                        onClick={() =>
                          void runAction(
                            "Generate Matches",
                            `/api/coordination/requests/${req.requestId}/matches`,
                            {}
                          )
                        }
                        disabled={Boolean(busyAction)}
                        className="px-3 py-1.5 rounded-lg border border-teal-500/50 text-teal-200 text-xs font-semibold disabled:opacity-40"
                      >
                        Run Matching
                      </button>
                    )}

                    <button
                      onClick={() =>
                        void runAction(
                          "Complete Request",
                          `/api/coordination/requests/${req.requestId}/complete`,
                          { notes: "Completed in Coordinator Demo Workspace" },
                          `Transition ${req.requestId} to COMPLETED?`
                        )
                      }
                      disabled={!canComplete || Boolean(busyAction)}
                      className="px-3 py-1.5 rounded-lg border border-emerald-400/50 bg-emerald-950/30 text-emerald-200 text-xs font-semibold disabled:opacity-40"
                    >
                      Complete Request
                    </button>
                  </div>
                </div>

                <WorkflowProgressBar status={req.status} />

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                  <div className="border border-slate-800 rounded-lg p-3 bg-[#07111E]">
                    <div className="font-semibold text-slate-200 mb-2">
                      Matched / Accepted Donors ({(req.candidates || []).length})
                    </div>
                    {(req.candidates || []).length === 0 ? (
                      <p className="text-slate-400">No candidate donors attached yet.</p>
                    ) : (
                      <ul className="space-y-1.5">
                        {req.candidates.map((c: any) => (
                          <li key={c.donorId} className="flex items-center justify-between gap-2">
                            <span>
                              <code>{c.donorId}</code> · {c.donorName} ({c.bloodGroup})
                            </span>
                            <span className="px-2 py-0.5 rounded bg-slate-800 text-teal-200">
                              {c.responseStatus}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div className="border border-slate-800 rounded-lg p-3 bg-[#07111E]">
                    <div className="font-semibold text-slate-200 mb-2">
                      Simulated Clinical Units ({units.length} collected · {authorizedUnits.length}{" "}
                      authorized)
                    </div>
                    {units.length === 0 ? (
                      <p className="text-slate-400">Awaiting C2 Blood Centre donation recording.</p>
                    ) : (
                      <ul className="space-y-1.5">
                        {units.map((u: any) => (
                          <li key={u.clinicalEventId} className="flex items-center justify-between">
                            <code>{u.unitId}</code>
                            <span className="text-slate-300">
                              Donor {u.donorId} · {u.collectedUnits} unit
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function CoordinatorDemoPage() {
  return (
    <DemoWorkspaceShell
      requiredRole="coordinator"
      title="Coordinator Dashboard"
      subtitle="Claim incoming requests (C1), inspect donor matching, monitor C2/C3 progress, and close fulfilled requests."
    >
      {() => <CoordinatorWorkspaceContent />}
    </DemoWorkspaceShell>
  );
}
