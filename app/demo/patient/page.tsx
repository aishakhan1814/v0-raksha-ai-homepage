"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRight, History, Plus, RefreshCw } from "lucide-react";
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
import {
  PatientBloodRequestForm,
  type PatientProfilePrefill,
} from "../../../components/patient/patient-blood-request-form";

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
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-slate-200">
          Recorded Clinical &amp; Coordination Milestones ({events.length})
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
  const [patientProfile, setPatientProfile] = useState<PatientProfilePrefill | null>(null);
  const [showRequestForm, setShowRequestForm] = useState(false);
  const [createSuccessMsg, setCreateSuccessMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedRequestId, setSelectedRequestId] = useState<string | null>(null);

  const loadTimeline = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [timelineRes, profileRes] = await Promise.all([
        fetch(`/api/patient/${encodeURIComponent(user.userId)}/timeline`, {
          cache: "no-store",
          credentials: "same-origin",
        }),
        fetch(`/api/patient/${encodeURIComponent(user.userId)}`, {
          cache: "no-store",
          credentials: "same-origin",
        }).catch(() => null),
      ]);

      const data = await timelineRes.json().catch(() => ({}));
      if (!timelineRes.ok || !data?.success) {
        setError(data?.error || `Failed to load patient timeline (HTTP ${timelineRes.status})`);
        return;
      }
      setTimeline(data);

      if (profileRes && profileRes.ok) {
        const profData = await profileRes.json().catch(() => null);
        if (profData?.success && profData?.patient) {
          setPatientProfile(profData.patient);
        }
      }
    } catch (err: any) {
      setError(err?.message || "Network error loading timeline");
    } finally {
      setLoading(false);
    }
  }, [user.userId]);

  useEffect(() => {
    void loadTimeline();
  }, [loadTimeline]);

  const { latestRun, previousRuns } = useMemo(
    () => partitionDemoTimelineRequests(timeline?.requests || []),
    [timeline]
  );

  const orderedRequests = useMemo(() => {
    return [latestRun, ...previousRuns].filter(Boolean) as DemoTimelineRequestItem[];
  }, [latestRun, previousRuns]);

  const selectedRequest = useMemo(() => {
    if (!orderedRequests.length) return null;
    if (selectedRequestId) {
      const match = orderedRequests.find((r) => r.requestId === selectedRequestId);
      if (match) return match;
    }
    return latestRun || orderedRequests[0] || null;
  }, [orderedRequests, selectedRequestId, latestRun]);

  const patientBloodGroup =
    patientProfile?.bloodGroup ||
    latestRun?.bloodGroup ||
    timeline?.requests?.[0]?.bloodGroup ||
    "Unavailable";

  const handleRequestCreated = async (createdRequest: any) => {
    setShowRequestForm(false);
    const reqId = createdRequest?.requestId || "New request";
    if (createdRequest?.requestId) {
      setSelectedRequestId(createdRequest.requestId);
    }
    setCreateSuccessMsg(
      `Blood request ${reqId} submitted to the Coordinator Queue (${createdRequest?.input?.bloodGroup || ""} · ${createdRequest?.input?.hospital || ""}).`
    );
    await loadTimeline();
  };

  const isViewingLatest = Boolean(
    selectedRequest && latestRun && selectedRequest.requestId === latestRun.requestId
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-white">C4 Patient Longitudinal Timeline</h2>
          <p className="text-xs sm:text-sm text-slate-300 mt-0.5">
            Submit a blood request, view one selected request&apos;s timeline at a time, and switch
            to older runs from your Request History list below.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setCreateSuccessMsg(null);
              setShowRequestForm((prev) => !prev);
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#2CA8A0] text-[#07111E] text-xs sm:text-sm font-semibold hover:opacity-90"
          >
            <Plus className="w-4 h-4" />
            {showRequestForm ? "Close Request Form" : "Create Blood Request"}
          </button>
          <button
            type="button"
            onClick={() => void loadTimeline()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-700 text-xs sm:text-sm font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh Timeline
          </button>
        </div>
      </div>

      {createSuccessMsg && (
        <div
          role="status"
          className="rounded-lg border border-emerald-500/50 bg-emerald-950/35 px-4 py-3 text-xs sm:text-sm text-emerald-100 flex flex-wrap items-center justify-between gap-2"
        >
          <span>{createSuccessMsg}</span>
          <a
            href="/demo/coordinator"
            className="inline-flex items-center gap-1 px-3 py-1 rounded bg-emerald-500/20 border border-emerald-400/40 text-emerald-200 text-xs font-semibold hover:bg-emerald-500/30"
          >
            Open Coordinator Portal
            <ArrowRight className="w-3.5 h-3.5" />
          </a>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-500/50 bg-red-950/40 p-3 text-xs sm:text-sm text-red-200"
        >
          {error}
        </div>
      )}

      <div className="border border-slate-800 bg-[#0B1626] rounded-xl p-4 text-xs sm:text-sm text-slate-200 flex flex-wrap gap-x-6 gap-y-2">
        <span>
          Patient: <strong className="text-white">{user.name}</strong> (
          <code>{timeline?.patientId || user.userId}</code>)
        </span>
        <span>
          Blood Group: <strong className="text-teal-200">{patientBloodGroup}</strong>
        </span>
        <span>
          Org/Site:{" "}
          <code>
            {user.organizationId || user.orgId || "ORG-DEMO-LOCAL"} /{" "}
            {user.siteId || "SITE-DEMO-01"}
          </code>
        </span>
        <span>
          Ownership Scope: <code>Self-only verified via /api/patient/[patientId]/timeline</code>
        </span>
      </div>

      {showRequestForm && (
        <PatientBloodRequestForm
          patientId={user.userId}
          patientName={user.name}
          profile={patientProfile}
          isDemo={Boolean(user.isDemo)}
          onCancel={() => setShowRequestForm(false)}
          onSuccess={handleRequestCreated}
        />
      )}

      {loading ? (
        <div className="border border-slate-800 bg-[#0B1626] rounded-xl p-6 text-sm text-slate-300">
          Loading your longitudinal transfusion timeline...
        </div>
      ) : !selectedRequest ? (
        <div className="border border-slate-800 bg-[#0B1626] rounded-xl p-6 text-sm text-slate-300 space-y-3">
          <p>
            No simulated requests recorded for patient <code>{user.userId}</code>.
          </p>
          {!showRequestForm && (
            <button
              type="button"
              onClick={() => setShowRequestForm(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#2CA8A0] text-[#07111E] text-xs sm:text-sm font-semibold hover:opacity-90"
            >
              <Plus className="w-4 h-4" />
              Create Blood Request
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          {/* Active Single Request Timeline */}
          <section aria-labelledby="selected-request-timeline-heading" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h3
                  id="selected-request-timeline-heading"
                  className="text-sm font-bold uppercase tracking-wider text-teal-300"
                >
                  {isViewingLatest ? "Latest Request Timeline" : "Selected Historical Request"}
                </h3>
                {selectedRequest.demoRunId && (
                  <span className="text-[11px] font-mono text-slate-400">
                    Run ID: {selectedRequest.demoRunId}
                  </span>
                )}
              </div>

              {!isViewingLatest && latestRun && (
                <button
                  type="button"
                  onClick={() => setSelectedRequestId(latestRun.requestId)}
                  className="px-3 py-1 rounded-lg border border-teal-500/40 bg-teal-950/30 text-teal-200 text-xs font-semibold hover:bg-teal-900/40"
                >
                  Switch to Latest Request ({latestRun.requestId})
                </button>
              )}
            </div>

            <article className="border-2 border-teal-400/50 bg-[#0B1626] rounded-xl p-5 space-y-5 shadow-lg shadow-teal-950/20">
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-base font-bold text-white">
                      {selectedRequest.requestId}
                    </span>
                    <span
                      className={`px-2.5 py-0.5 rounded text-xs font-semibold ${
                        selectedRequest.status === "COMPLETED"
                          ? "bg-emerald-500/20 text-emerald-200"
                          : "bg-teal-500/20 text-teal-200"
                      }`}
                    >
                      {selectedRequest.status}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-200 text-xs font-semibold">
                      SIMULATED TRANSFUSION RECORD
                    </span>
                  </div>
                  <div className="text-xs sm:text-sm text-slate-300">
                    Current Stage:{" "}
                    <strong className="text-white">
                      {describeWorkflowStage(selectedRequest.status)}
                    </strong>
                  </div>
                </div>

                <div className="text-xs text-slate-400 sm:text-right">
                  <div>Last Updated: {formatTimestamp(selectedRequest.updatedAt)}</div>
                  {selectedRequest.demoRunStartedAt && (
                    <div>Run Started: {formatTimestamp(selectedRequest.demoRunStartedAt)}</div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="rounded-lg border border-slate-800 bg-[#07111E] p-3">
                  <div className="text-slate-400">Blood Group</div>
                  <div className="text-sm font-bold text-teal-200 mt-0.5">
                    {selectedRequest.bloodGroup || "Unavailable"}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-[#07111E] p-3">
                  <div className="text-slate-400">Care Location</div>
                  <div className="text-sm font-semibold text-white mt-0.5">
                    {selectedRequest.hospital || "Unavailable"}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-[#07111E] p-3">
                  <div className="text-slate-400">Urgency</div>
                  <div className="text-sm font-semibold text-white mt-0.5">
                    {selectedRequest.urgency || "ROUTINE"}
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-200">
                  C1–C4 Workflow Progress
                </div>
                <WorkflowProgressBar status={selectedRequest.status} />
              </div>

              <MilestoneList
                events={selectedRequest.events || []}
                status={selectedRequest.status}
              />
            </article>
          </section>

          {/* Compact Request History Selector */}
          <section
            aria-labelledby="request-history-heading"
            className="border border-slate-800 bg-[#0B1626] rounded-xl p-4 sm:p-5 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-[#2CA8A0]" />
                <div>
                  <h3 id="request-history-heading" className="text-sm font-bold text-slate-100">
                    Request History ({orderedRequests.length})
                  </h3>
                  <p className="text-xs text-slate-400">
                    Click any request below to load its timeline above ({previousRuns.length}{" "}
                    earlier run{previousRuns.length === 1 ? "" : "s"} preserved in{" "}
                    <code>raksha_demo</code>).
                  </p>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              {orderedRequests.map((run) => {
                const isSelected = run.requestId === selectedRequest.requestId;
                const isLatest = latestRun?.requestId === run.requestId;
                return (
                  <button
                    key={run.requestId}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => setSelectedRequestId(run.requestId)}
                    className={`w-full text-left rounded-lg border p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 transition-colors ${
                      isSelected
                        ? "border-[#2CA8A0] bg-[#0D2332]"
                        : "border-slate-800 bg-[#07111E] hover:border-slate-700 hover:bg-[#0E1B2E]"
                    }`}
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs sm:text-sm font-bold text-white">
                          {run.requestId}
                        </span>
                        {isLatest && (
                          <span className="px-2 py-0.5 rounded bg-teal-500/20 text-teal-200 text-[10px] font-bold uppercase">
                            Latest
                          </span>
                        )}
                        <span className="px-2 py-0.5 rounded bg-slate-800 text-teal-200 text-[11px] font-semibold">
                          {run.status}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-200 text-[11px] font-semibold">
                          SIMULATED
                        </span>
                      </div>
                      <div className="text-xs text-slate-400">
                        {run.bloodGroup} · {run.urgency || "ROUTINE"} · {run.hospital || "Hospital"}{" "}
                        · Updated {formatTimestamp(run.updatedAt)}
                      </div>
                    </div>

                    <span
                      className={`self-start sm:self-auto px-3 py-1 rounded-md text-xs font-semibold ${
                        isSelected
                          ? "bg-[#2CA8A0] text-[#07111E]"
                          : "border border-slate-700 text-slate-200"
                      }`}
                    >
                      {isSelected ? "Viewing Timeline" : "Open Timeline"}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

export default function PatientDemoPage() {
  return (
    <DemoWorkspaceShell
      requiredRole="patient"
      title="Patient Dashboard"
      subtitle="Submit a simulated blood request, track one selected request timeline at a time, and switch between preserved C4 demo runs."
    >
      {(user) => <PatientWorkspaceContent user={user} />}
    </DemoWorkspaceShell>
  );
}
