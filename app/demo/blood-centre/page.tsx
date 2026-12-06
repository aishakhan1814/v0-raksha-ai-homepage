"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  DemoWorkspaceShell,
  WorkflowProgressBar,
} from "../../../components/demo/demo-workspace-shell";

function BloodCentreWorkspaceContent() {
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
        setError(data?.error || `Failed to load scoped requests (HTTP ${res.status})`);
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

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-bold">C2 Donor Screening & Simulated Unit Collection</h2>
        <button
          onClick={() => void loadRequests()}
          disabled={loading || Boolean(busyAction)}
          className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs font-semibold hover:bg-slate-800 disabled:opacity-50"
        >
          Refresh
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
          Loading blood-centre assignments...
        </div>
      ) : requests.length === 0 ? (
        <div className="border border-slate-800 bg-[#0B1626] rounded-xl p-6 text-sm text-slate-300">
          No scoped requests available for this Blood Centre site.
        </div>
      ) : (
        <div className="space-y-4">
          {requests.map((req) => {
            const events = req.clinicalEvents || [];
            const acceptedDonors = (req.candidates || []).filter(
              (c: any) => c.responseStatus === "ACCEPTED"
            );

            return (
              <article
                key={req.requestId}
                className="border border-slate-800 bg-[#0B1626] rounded-xl p-5 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-bold">{req.requestId}</span>
                      <span className="px-2 py-0.5 rounded bg-teal-500/20 text-teal-200 text-xs font-semibold">
                        {req.status}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-200 text-xs font-semibold">
                        SIMULATED CLINICAL DATA
                      </span>
                    </div>
                    <p className="text-xs text-slate-400 mt-1">
                      Assigned Coordinator:{" "}
                      <code>{req.assignedCoordinatorId || "Not claimed yet (run C1 first)"}</code>{" "}
                      · Blood Group: <strong>{req.input?.bloodGroup}</strong>
                    </p>
                  </div>
                </div>

                <WorkflowProgressBar status={req.status} />

                <div className="space-y-3">
                  {acceptedDonors.length === 0 ? (
                    <p className="text-xs text-slate-400">
                      No accepted donors on this request.
                    </p>
                  ) : (
                    acceptedDonors.map((donor: any) => {
                      const screening = events.find(
                        (e: any) => e.type === "SCREENING" && e.donorId === donor.donorId
                      );
                      const donation = events.find(
                        (e: any) => e.type === "DONATION" && e.donorId === donor.donorId
                      );
                      const canScreen =
                        !screening && req.status !== "COMPLETED" && req.status !== "CANCELLED";
                      const canDonate =
                        screening?.outcome === "PASSED" &&
                        !donation &&
                        req.status !== "COMPLETED" &&
                        req.status !== "CANCELLED";

                      return (
                        <div
                          key={donor.donorId}
                          className="border border-slate-800 bg-[#07111E] rounded-lg p-4 space-y-3"
                        >
                          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                            <div className="text-xs space-y-1">
                              <div className="font-semibold text-white">
                                {donor.donorName} (<code>{donor.donorId}</code>) · {donor.bloodGroup}
                              </div>
                              <div className="text-slate-300">
                                Screening Status:{" "}
                                <strong>{screening ? screening.outcome : "PENDING"}</strong> ·
                                Donation Status:{" "}
                                <strong>
                                  {donation ? `RECORDED (${donation.unitId})` : "PENDING"}
                                </strong>
                              </div>
                            </div>

                            <div className="flex flex-wrap gap-2">
                              <button
                                onClick={() =>
                                  void runAction(
                                    "Record Screening PASSED",
                                    `/api/coordination/requests/${req.requestId}/screening`,
                                    { donorId: donor.donorId, outcome: "PASSED" },
                                    `Record simulated screening PASSED for ${donor.donorId}?`
                                  )
                                }
                                disabled={!canScreen || Boolean(busyAction)}
                                className="px-3 py-1.5 rounded-lg bg-[#2CA8A0] text-[#07111E] text-xs font-semibold disabled:opacity-40"
                              >
                                Record Screening PASSED
                              </button>
                              <button
                                onClick={() =>
                                  void runAction(
                                    "Record Simulated Donation",
                                    `/api/coordination/requests/${req.requestId}/donation`,
                                    {
                                      donorId: donor.donorId,
                                      unitId: `UNIT-DEMO-SIM-${Date.now()}`,
                                      collectedUnits: 1,
                                      collectedAt: new Date(Date.now() - 60_000).toISOString(),
                                    },
                                    `Record simulated blood unit donation for ${donor.donorId}?`
                                  )
                                }
                                disabled={!canDonate || Boolean(busyAction)}
                                className="px-3 py-1.5 rounded-lg border border-teal-400/50 text-teal-200 text-xs font-semibold disabled:opacity-40"
                              >
                                Record Simulated Unit
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function BloodCentreDemoPage() {
  return (
    <DemoWorkspaceShell
      requiredRole="blood_centre"
      title="Blood Centre Dashboard"
      subtitle="Inspect assigned requests, record C2 donor screening outcomes, and log simulated unit donations."
    >
      {() => <BloodCentreWorkspaceContent />}
    </DemoWorkspaceShell>
  );
}
