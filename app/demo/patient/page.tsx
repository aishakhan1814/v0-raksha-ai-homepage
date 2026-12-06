"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  DemoSessionUser,
  DemoWorkspaceShell,
  WorkflowProgressBar,
} from "../../../components/demo/demo-workspace-shell";
import {
  DemoTimelineRequestItem,
  describeWorkflowStage,
  partitionDemoTimelineRequests,
} from "../../../lib/demo/patient-timeline";

function formatTimestamp(ts?: string): string {
  if (!ts) return "Unavailable";
  const parsed = Date.parse(ts);
  if (!Number.isFinite(parsed)) return "Unavailable";
  return new Date(parsed).toLocaleString();
}

function MilestoneList({
  events,
  status,
}: {
  events: DemoTimelineRequestItem["events"];
  status: string;
}) {
  const isCompleted = status.toUpperCase() === "COMPLETED";

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-slate-200">
          Recorded Clinical & Coordination Milestones ({events.length})
        </span>
        <span
          className={`px-2 py-0.5 rounded font-semibold ${
            isCompleted
              ? "bg-emerald-500/20 text-emerald-200"
              : "bg-amber-500/20 text-amber-200"
          }`}
        >
          {isCompleted ? "All C1–C4 Stages Completed" : "In Progress — Pending Remaining Stages"}
        </span>
      </div>

      {events.length === 0 ? (
        <p className="text-xs text-slate-400">No milestones recorded yet for this run.</p>
      ) : (
        <ol className="space-y-2.5 border-l-2 border-teal-500/40 pl-4">
          {events.map((ev) => (
            <li key={ev.eventId} className="text-xs space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-1.5 py-0.5 rounded bg-teal-500/20 text-teal-200 text-[10px] font-bold uppercase">
                  Completed
                </span>
                <span className="font-semibold text-white">{ev.label}</span>
              </div>
              <div className="text-slate-300">{ev.description}</div>
              <div className="text-[11px] text-slate-500">{formatTimestamp(ev.timestamp)}</div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function PatientWorkspaceContent({ user }: { user: DemoSessionUser }) {
  const [timeline, setTimeline] = useState<{
    patientId?: string;
    requests?: DemoTimelineRequestItem[];
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showPreviousSection, setShowPreviousSection] = useState(false);
  const [expandedPreviousIds, setExpandedPreviousIds] = useState<Record<string, boolean>>({});

  const loadTimeline = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/patient/${encodeURIComponent(user.userId)}/timeline`, {
        cache: "no-store",
        credentials: "same-origin",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setError(data?.error || `Failed to load patient timeline (HTTP ${res.status})`);
        return;
      }
      setTimeline(data);
    } catch (err: any) {
      setError(err?.message || "Network error loading timeline");
    } finally {
      setLoading(false);
    }
  }, [user.userId]);

  useEffect(() => {
    void loadTimeline();
  }, [loadTimeline]);

  const { latestRun, previousRuns } = partitionDemoTimelineRequests(timeline?.requests || []);
  const patientBloodGroup =
    latestRun?.bloodGroup || timeline?.requests?.[0]?.bloodGroup || "Unavailable";

  const togglePreviousItem = (requestId: string) => {
    setExpandedPreviousIds((prev) => ({ ...prev, [requestId]: !prev[requestId] }));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold">C4 Patient Longitudinal Timeline</h2>
          <p className="text-xs text-slate-400">
            Displays your latest simulated care-coordination run prominently, with older runs
            preserved below.
          </p>
        </div>
        <button
          onClick={() => void loadTimeline()}
          disabled={loading}
          className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs font-semibold hover:bg-slate-800 disabled:opacity-50"
        >
          Refresh Timeline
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

      <div className="border border-slate-800 bg-[#0B1626] rounded-xl p-4 text-xs text-slate-300 flex flex-wrap gap-x-6 gap-y-2">
        <span>
          Patient: <strong className="text-white">{user.name}</strong> (
          <code>{timeline?.patientId || user.userId}</code>)
        </span>
        <span>
          Blood Group: <strong className="text-teal-200">{patientBloodGroup}</strong>
        </span>
        <span>
          Ownership Scope: <code>Self-only verified via /api/patient/[patientId]/timeline</code>
        </span>
      </div>

      {loading ? (
        <div className="border border-slate-800 bg-[#0B1626] rounded-xl p-6 text-sm text-slate-300">
          Loading your longitudinal transfusion timeline...
        </div>
      ) : !latestRun ? (
        <div className="border border-slate-800 bg-[#0B1626] rounded-xl p-6 text-sm text-slate-300">
          No simulated requests recorded for patient <code>{user.userId}</code>.
        </div>
      ) : (
        <>
          <section aria-labelledby="latest-demo-run-heading" className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3
                id="latest-demo-run-heading"
                className="text-sm font-bold uppercase tracking-wider text-teal-300"
              >
                Latest Demo Run
              </h3>
              {latestRun.demoRunId && (
                <span className="text-[11px] font-mono text-slate-400">
                  Run ID: {latestRun.demoRunId}
                </span>
              )}
            </div>

            <article className="border-2 border-teal-400/50 bg-[#0B1626] rounded-xl p-5 space-y-5 shadow-lg shadow-teal-950/20">
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-base font-bold text-white">
                      {latestRun.requestId}
                    </span>
                    <span
                      className={`px-2.5 py-0.5 rounded text-xs font-semibold ${
                        latestRun.status === "COMPLETED"
                          ? "bg-emerald-500/20 text-emerald-200"
                          : "bg-teal-500/20 text-teal-200"
                      }`}
                    >
                      {latestRun.status}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-200 text-xs font-semibold">
                      SIMULATED TRANSFUSION RECORD
                    </span>
                  </div>
                  <div className="text-xs text-slate-300">
                    Current Stage:{" "}
                    <strong className="text-white">
                      {describeWorkflowStage(latestRun.status)}
                    </strong>
                  </div>
                </div>

                <div className="text-xs text-slate-400 sm:text-right">
                  <div>Last Updated: {formatTimestamp(latestRun.updatedAt)}</div>
                  {latestRun.demoRunStartedAt && (
                    <div>Run Started: {formatTimestamp(latestRun.demoRunStartedAt)}</div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="rounded-lg border border-slate-800 bg-[#07111E] p-3">
                  <div className="text-slate-400">Blood Group</div>
                  <div className="text-sm font-bold text-teal-200 mt-0.5">
                    {latestRun.bloodGroup || "Unavailable"}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-[#07111E] p-3">
                  <div className="text-slate-400">Care Location</div>
                  <div className="text-sm font-semibold text-white mt-0.5">
                    {latestRun.hospital || "Unavailable"}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-[#07111E] p-3">
                  <div className="text-slate-400">Urgency</div>
                  <div className="text-sm font-semibold text-white mt-0.5">
                    {latestRun.urgency || "ROUTINE"}
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-200">
                  C1–C4 Workflow Progress
                </div>
                <WorkflowProgressBar status={latestRun.status} />
              </div>

              <MilestoneList events={latestRun.events || []} status={latestRun.status} />
            </article>
          </section>

          <section
            aria-labelledby="previous-demo-runs-heading"
            className="border border-slate-800 bg-[#0B1626] rounded-xl p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3
                  id="previous-demo-runs-heading"
                  className="text-sm font-bold text-slate-200"
                >
                  Previous Demo Runs ({previousRuns.length})
                </h3>
                <p className="text-xs text-slate-400">
                  Earlier simulated walkthrough requests preserved in <code>raksha_demo</code>.
                </p>
              </div>
              <button
                type="button"
                aria-expanded={showPreviousSection}
                onClick={() => setShowPreviousSection((prev) => !prev)}
                className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs font-semibold text-slate-200 hover:bg-slate-800"
              >
                {showPreviousSection ? "Hide Previous Runs" : "Show Previous Runs"}
              </button>
            </div>

            {showPreviousSection && (
              <div className="space-y-3 pt-1">
                {previousRuns.length === 0 ? (
                  <div className="rounded-lg border border-slate-800 bg-[#07111E] p-4 text-xs text-slate-400">
                    No previous simulated runs exist yet. Only the latest demo run is on record.
                  </div>
                ) : (
                  previousRuns.map((run) => {
                    const isExpanded = Boolean(expandedPreviousIds[run.requestId]);
                    return (
                      <article
                        key={run.requestId}
                        className="rounded-lg border border-slate-800 bg-[#07111E] p-4 space-y-3"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-xs font-bold text-white">
                                {run.requestId}
                              </span>
                              <span className="px-2 py-0.5 rounded bg-slate-800 text-teal-200 text-[11px] font-semibold">
                                {run.status}
                              </span>
                              <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-200 text-[11px] font-semibold">
                                SIMULATED
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-400">
                              {run.bloodGroup} · {run.urgency} · Updated{" "}
                              {formatTimestamp(run.updatedAt)}
                            </div>
                          </div>

                          <button
                            type="button"
                            aria-expanded={isExpanded}
                            onClick={() => togglePreviousItem(run.requestId)}
                            className="self-start sm:self-auto px-2.5 py-1 rounded border border-slate-700 text-xs font-semibold text-slate-200 hover:bg-slate-800"
                          >
                            {isExpanded ? "Hide Details" : "Inspect Record"}
                          </button>
                        </div>

                        {isExpanded && (
                          <div className="space-y-3 pt-2 border-t border-slate-800">
                            <div className="text-xs text-slate-300">
                              Care Location: <strong>{run.hospital || "Unavailable"}</strong> ·
                              Stage: <strong>{describeWorkflowStage(run.status)}</strong>
                            </div>
                            <WorkflowProgressBar status={run.status} />
                            <MilestoneList events={run.events || []} status={run.status} />
                          </div>
                        )}
                      </article>
                    );
                  })
                )}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

export default function PatientDemoPage() {
  return (
    <DemoWorkspaceShell
      requiredRole="patient"
      title="Patient Dashboard"
      subtitle="View your latest simulated transfusion run prominently, with earlier demo history preserved below."
    >
      {(user) => <PatientWorkspaceContent user={user} />}
    </DemoWorkspaceShell>
  );
}
