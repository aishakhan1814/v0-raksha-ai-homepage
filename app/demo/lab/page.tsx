"use client";

import React, { useCallback, useEffect, useState } from "react";
import { DemoWorkspaceShell } from "../../../components/demo/demo-workspace-shell";

function LabWorkspaceContent() {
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
        setError(data?.error || `Failed to load laboratory units (HTTP ${res.status})`);
        return;
      }
      setRequests(data.requests || []);
    } catch (err: any) {
      setError(err?.message || "Network error loading laboratory units");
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
    confirmText: string
  ) => {
    if (!window.confirm(confirmText)) return;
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
    <div className="space-y-5">
      <div className="border border-amber-400/40 bg-amber-950/20 rounded-xl px-4 py-3 text-xs text-amber-100">
        <strong>SIMULATED LABORATORY WORKSPACE:</strong> All units, crossmatch compatibility
        results, and release authorizations displayed here are synthetic academic records—not actual
        clinical laboratory testing.
      </div>

      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-bold">C3 Crossmatch & Simulated Unit Authorization</h2>
        <button
          onClick={() => void loadRequests()}
          disabled={loading || Boolean(busyAction)}
          className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs font-semibold hover:bg-slate-800 disabled:opacity-50"
        >
          Refresh Units
        </button>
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
          Loading simulated laboratory units...
        </div>
      ) : unitRows.length === 0 ? (
        <div className="border border-slate-800 bg-[#0B1626] rounded-xl p-6 text-sm text-slate-300">
          No simulated units awaiting laboratory processing yet. Record a C2 donation in the Blood
          Centre workspace first.
        </div>
      ) : (
        <div className="overflow-x-auto border border-slate-800 bg-[#0B1626] rounded-xl">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-[#07111E] text-slate-300">
              <tr>
                <th className="px-4 py-3">Simulated Unit ID</th>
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
                      <div className="text-[11px] font-sans text-amber-300">SIMULATED UNIT</div>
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
                          {crossmatchLabel} (Simulated)
                        </span>
                      ) : (
                        <span className="text-slate-400">PENDING</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {row.authorization ? (
                        <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-200 font-semibold">
                          AUTHORIZED (Simulated)
                        </span>
                      ) : (
                        <span className="text-slate-400">PENDING</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-2">
                        <button
                          onClick={() =>
                            void runAction(
                              "Record Crossmatch COMPATIBLE",
                              `/api/coordination/requests/${row.requestId}/crossmatch`,
                              {
                                unitId: row.unitId,
                                compatible: true,
                                notes: "Simulated academic crossmatch",
                              },
                              `Record simulated COMPATIBLE crossmatch for ${row.unitId}?`
                            )
                          }
                          disabled={!canCrossmatch || Boolean(busyAction)}
                          className="px-2.5 py-1 rounded bg-[#2CA8A0] text-[#07111E] font-semibold disabled:opacity-40"
                        >
                          Crossmatch Compatible
                        </button>
                        <button
                          onClick={() =>
                            void runAction(
                              "Authorize Simulated Unit",
                              `/api/coordination/requests/${row.requestId}/authorize-unit`,
                              { unitId: row.unitId },
                              `Authorize simulated unit ${row.unitId} for release?`
                            )
                          }
                          disabled={!canAuthorize || Boolean(busyAction)}
                          className="px-2.5 py-1 rounded border border-emerald-400/50 text-emerald-200 font-semibold disabled:opacity-40"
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
    </div>
  );
}

export default function LabDemoPage() {
  return (
    <DemoWorkspaceShell
      requiredRole="lab"
      title="Laboratory Dashboard"
      subtitle="Process simulated blood units, record C3 crossmatch compatibility, and authorize units for release."
    >
      {() => <LabWorkspaceContent />}
    </DemoWorkspaceShell>
  );
}
