"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Bell,
  Calendar,
  Check,
  ChevronRight,
  ClipboardList,
  Droplets,
  FlaskConical,
  RefreshCw,
  Users,
} from "lucide-react";
import {
  DemoSessionUser,
  DemoWorkspaceShell,
  WorkflowProgressBar,
} from "../../../components/demo/demo-workspace-shell";
import { useInAppNotifications } from "../../../lib/notifications/use-in-app-notifications";
import { InAppNotificationPanel } from "../../../components/notifications/in-app-notification-panel";
import {
  CoordinatorAppointmentSection,
  CoordinatorPreLabReportsSection,
} from "../../../components/demo/coordinator-phase2a-panel";
import {
  COORDINATOR_QUEUES,
  classifyCoordinatorQueue,
  computeCoordinatorQueueCounts,
  getCoordinatorNextActionSummary,
  type CoordinatorQueueKey,
} from "../../../lib/coordination/ui-helpers";

type DetailTabKey = "shortlist" | "appointment" | "lab" | "units";

function getUrgencyPillClass(urgency?: string): string {
  switch ((urgency || "").toUpperCase()) {
    case "CRITICAL":
    case "EMERGENCY":
      return "bg-rose-500/20 text-rose-200 border border-rose-500/40";
    case "URGENT":
      return "bg-amber-500/20 text-amber-200 border border-amber-500/40";
    default:
      return "bg-slate-800 text-slate-200 border border-slate-700";
  }
}

function getStatusPillClass(status?: string): string {
  if (status === "COMPLETED") {
    return "bg-emerald-500/20 text-emerald-200 border border-emerald-500/35";
  }
  if (status === "CANCELLED" || status === "COORDINATOR_REJECTED") {
    return "bg-rose-500/20 text-rose-200 border border-rose-500/35";
  }
  return "bg-teal-500/20 text-teal-200 border border-teal-500/35";
}

function CoordinatorWorkspaceContent({ user }: { user: DemoSessionUser }) {
  const [requests, setRequests] = useState<any[]>([]);
  const [selectedByReq, setSelectedByReq] = useState<Record<string, string[]>>({});
  const [reportsByReq, setReportsByReq] = useState<Record<string, any[]>>({});
  const [appointmentsByReq, setAppointmentsByReq] = useState<Record<string, any[]>>({});

  const [activeQueue, setActiveQueue] = useState<CoordinatorQueueKey | "ALL">("NEW_UNCLAIMED");
  const [selectedRequestId, setSelectedRequestId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<DetailTabKey>("shortlist");

  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadRequests = useCallback(async (isBackground = false) => {
    if (!isBackground) {
      setLoading(true);
      setError(null);
    }
    try {
      const res = await fetch("/api/coordination/requests", {
        cache: "no-store",
        credentials: "same-origin",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        if (!isBackground) {
          setError(data?.error || `Failed to load demo requests (HTTP ${res.status})`);
        }
        return;
      }
      const reqList = data.requests || [];
      setRequests(reqList);

      // Default shortlist selection to the #1 canonical primary donor when none chosen yet
      setSelectedByReq((prev) => {
        const next = { ...prev };
        for (const r of reqList) {
          if (!next[r.requestId] && Array.isArray(r.candidates) && r.candidates.length > 0) {
            next[r.requestId] = [r.candidates[0].donorId];
          }
        }
        return next;
      });

      // Load pre-lab reports & appointments for active assigned requests owned by this coordinator
      const ownedActive = reqList.filter(
        (r: any) =>
          ["PARTIALLY_ACCEPTED", "ACCEPTED_FULFILLED", "ESCALATED", "COMPLETED"].includes(r.status) &&
          (!r.assignedCoordinatorId || r.assignedCoordinatorId === user.userId)
      );
      if (ownedActive.length > 0) {
        const [reportPairs, apptPairs] = await Promise.all([
          Promise.all(
            ownedActive.map(async (r: any) => {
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
          ),
          Promise.all(
            ownedActive.map(async (r: any) => {
              try {
                const aRes = await fetch(
                  `/api/coordination/requests/${encodeURIComponent(r.requestId)}/appointment`,
                  { cache: "no-store", credentials: "same-origin" }
                );
                const aData = await aRes.json().catch(() => ({}));
                return [r.requestId, aRes.ok && aData?.success ? aData.appointments || [] : []] as const;
              } catch {
                return [r.requestId, []] as const;
              }
            })
          ),
        ]);
        setReportsByReq(Object.fromEntries(reportPairs));
        setAppointmentsByReq(Object.fromEntries(apptPairs));
      }
    } catch (err: any) {
      if (!isBackground) {
        setError(err?.message || "Network error loading requests");
      }
    } finally {
      if (!isBackground) {
        setLoading(false);
      }
    }
  }, [user.userId]);

  const {
    notifications,
    unreadCount,
    loading: notificationLoading,
    pollError,
    actionError,
    lastSyncedAt,
    markingId,
    refreshNow: refreshNotifications,
    markAsRead,
    markAllAsRead,
  } = useInAppNotifications({
    enabled: Boolean(user?.userId),
    pollIntervalMs: 5000,
    onPollSync: () => loadRequests(true),
  });

  useEffect(() => {
    void loadRequests(false);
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
      await Promise.all([loadRequests(false), refreshNotifications()]);
    } catch (err: any) {
      setError(err?.message || `${label} failed`);
    } finally {
      setBusyAction(null);
    }
  };

  const toggleDonorSelection = (requestId: string, donorId: string) => {
    setSelectedByReq((prev) => {
      const current = prev[requestId] || [];
      const next = current.includes(donorId)
        ? current.filter((id) => id !== donorId)
        : [...current, donorId];
      return { ...prev, [requestId]: next };
    });
  };

  const queueCounts = useMemo(() => computeCoordinatorQueueCounts(requests), [requests]);

  const filteredRequests = useMemo(() => {
    if (activeQueue === "ALL") return requests;
    return requests.filter((req) => classifyCoordinatorQueue(req) === activeQueue);
  }, [requests, activeQueue]);

  const selectedRequest = useMemo(
    () => requests.find((r) => r.requestId === selectedRequestId) || null,
    [requests, selectedRequestId]
  );

  const openRequestDetail = useCallback(
    (req: any, preferredTab?: DetailTabKey) => {
      const q = classifyCoordinatorQueue(req);
      setActiveQueue(q);
      setSelectedRequestId(req.requestId);

      if (preferredTab) {
        setDetailTab(preferredTab);
        return;
      }
      const reqReports = reportsByReq[req.requestId] || [];
      const pendingDecisionCount = reqReports.filter((rp: any) => !rp.coordinatorDecision).length;
      const acceptedDonors = (req.candidates || []).filter(
        (c: any) => c.responseStatus === "ACCEPTED"
      );

      if (pendingDecisionCount > 0 || reqReports.length > 0) {
        setDetailTab("lab");
      } else if (acceptedDonors.length > 0) {
        setDetailTab("appointment");
      } else {
        setDetailTab("shortlist");
      }
    },
    [reportsByReq]
  );

  const activeQueueMeta =
    activeQueue === "ALL"
      ? { label: "All Requests", description: "Complete list of requests across every queue." }
      : COORDINATOR_QUEUES.find((q) => q.key === activeQueue) || COORDINATOR_QUEUES[0];

  return (
    <div className="space-y-5">
      {/* Top Workspace Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-white">
            Blood Request Queue &amp; Coordination ({user.userId})
          </h2>
          <p className="text-sm text-slate-300 mt-0.5">
            Select a workflow queue below, open one request at a time, and follow its{" "}
            <strong>Next Action:</strong> prompt from claim through pre-lab verification.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => void Promise.all([loadRequests(false), refreshNotifications()])}
            disabled={loading || Boolean(busyAction)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-700 text-xs sm:text-sm font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh Queue
          </button>
          <button
            onClick={() =>
              void runAction(
                "Create Demo O+ Request",
                "/api/coordination/requests",
                {
                  patientId: "PAT-DEMO-001",
                  patientName: "Demo Patient (Simulated)",
                  bloodGroup: "O+",
                  city: "Jubilee Hills, Hyderabad",
                  latitude: 17.4165,
                  longitude: 78.4382,
                  hospital: "Apollo Hospitals Jubilee Hills",
                  unitsRequired: 1,
                  urgency: "URGENT",
                  antibodyHistoryStatus: "negative",
                  antibodyHistory: [],
                }
              )
            }
            disabled={Boolean(busyAction)}
            className="px-4 py-2 rounded-lg bg-[#2CA8A0] text-[#07111E] text-xs sm:text-sm font-semibold hover:opacity-90 disabled:opacity-50"
          >
            + New Demo Request (O+ Hyderabad)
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
            className="px-3.5 py-2 rounded-lg border border-amber-400/50 bg-amber-950/30 text-amber-200 text-xs sm:text-sm font-semibold hover:bg-amber-900/40 disabled:opacity-50"
          >
            Reset C1–C4 Walkthrough Request
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-500/50 bg-red-950/40 p-3 text-xs sm:text-sm text-red-200"
        >
          {error}
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="rounded-lg border border-teal-500/50 bg-teal-950/40 p-3 text-xs sm:text-sm text-teal-200"
        >
          {notice}
        </div>
      )}

      {selectedRequest ? (
        /* Dedicated Single-Request Detail View */
        (() => {
          const req = selectedRequest;
          const units = (req.clinicalEvents || []).filter((e: any) => e.type === "DONATION");
          const authorizedUnits = (req.clinicalEvents || []).filter(
            (e: any) => e.type === "UNIT_AUTHORIZED"
          );
          const canClaim =
            !req.assignedCoordinatorId &&
            req.status !== "COMPLETED" &&
            req.status !== "CANCELLED";
          const canMatch = req.status === "CREATED";
          const isAntibodyReview =
            req.status === "PENDING_COORDINATOR_REVIEW" &&
            (req.clinicalMatchingStatus?.status === "REVIEW" ||
              req.clinicalMatchingStatus?.status === "BLOCKED");
          const canApprove =
            req.status === "PENDING_COORDINATOR_REVIEW" &&
            (req.candidates || []).length > 0 &&
            !isAntibodyReview;
          const canOutreach =
            req.status === "COORDINATOR_APPROVED" || req.status === "OUTREACH_PENDING";
          const canComplete =
            (req.status === "ACCEPTED_FULFILLED" || req.status === "ESCALATED") &&
            authorizedUnits.length > 0;

          const selectedIds = selectedByReq[req.requestId] || [];
          const acceptedDonors = (req.candidates || []).filter(
            (c: any) => c.responseStatus === "ACCEPTED"
          );
          const reqReports = reportsByReq[req.requestId] || [];
          const reqAppts = appointmentsByReq[req.requestId] || [];
          const pendingDecisionCount = reqReports.filter((rp: any) => !rp.coordinatorDecision).length;
          const nextStepHint = getCoordinatorNextActionSummary(req, reqReports);

          const detailTabs: Array<{
            id: DetailTabKey;
            label: string;
            badge?: number;
            icon: React.ReactNode;
          }> = [
            {
              id: "shortlist",
              label: `Shortlist & Gate 2 (${(req.candidates || []).length})`,
              icon: <Users className="w-3.5 h-3.5" />,
            },
            {
              id: "appointment",
              label: `Appointment & Prep (${reqAppts.length})`,
              icon: <Calendar className="w-3.5 h-3.5" />,
            },
            {
              id: "lab",
              label: `Pre-Lab & Decision (${reqReports.length})`,
              badge: pendingDecisionCount > 0 ? pendingDecisionCount : undefined,
              icon: <FlaskConical className="w-3.5 h-3.5" />,
            },
            {
              id: "units",
              label: `Clinical Units (${units.length})`,
              icon: <Droplets className="w-3.5 h-3.5" />,
            },
          ];

          return (
            <div className="space-y-4">
              {/* Back Navigation & Unread Notification Shortcut */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setSelectedRequestId(null)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-700 bg-[#0B1626] text-xs sm:text-sm font-semibold text-slate-100 hover:bg-slate-800"
                  >
                    <ArrowLeft className="w-4 h-4 text-[#2CA8A0]" />
                    Back to Queue
                  </button>
                  <span className="text-xs text-slate-400">
                    Queue: <strong className="text-slate-200">{activeQueueMeta.label}</strong>
                  </span>
                </div>

                {unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const latestUnread = notifications.find((n) => !n.isRead);
                      const target = latestUnread
                        ? requests.find((r) => r.requestId === latestUnread.requestId)
                        : null;
                      if (latestUnread && target) {
                        openRequestDetail(
                          target,
                          latestUnread.type === "PRE_LAB_REPORT" ? "lab" : "shortlist"
                        );
                        void markAsRead(latestUnread.notificationId);
                      } else {
                        setSelectedRequestId(null);
                      }
                    }}
                    className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-amber-400/50 bg-amber-950/30 text-amber-200 text-xs font-semibold hover:bg-amber-900/40"
                  >
                    <Bell className="w-3.5 h-3.5" />
                    {unreadCount} unread notification{unreadCount === 1 ? "" : "s"}
                  </button>
                )}
              </div>

              {/* Single Request Summary + Primary Actions */}
              <article
                id={`req-card-${req.requestId}`}
                className="border border-slate-800 rounded-xl p-5 sm:p-6 space-y-5 bg-[#0B1626]"
              >
                {/* Clean Request Header: ID & status badges first */}
                <div className="flex flex-col gap-4 pb-4 border-b border-slate-800/90">
                  <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="font-mono text-base sm:text-xl font-bold text-white tracking-tight">
                        {req.requestId}
                      </span>
                      <span
                        className={`px-2.5 py-0.5 rounded-md text-xs font-semibold ${getStatusPillClass(
                          req.status
                        )}`}
                      >
                        {req.status}
                      </span>
                      <span
                        className={`px-2.5 py-0.5 rounded-md text-xs font-semibold ${getUrgencyPillClass(
                          req.input?.urgency
                        )}`}
                      >
                        {req.input?.urgency || "ROUTINE"}
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/30 text-amber-200 text-[11px] font-semibold">
                        SIMULATED
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        onClick={() =>
                          void runAction(
                            "C1 Assign Coordinator",
                            `/api/coordination/requests/${req.requestId}/assign`,
                            {},
                            `Claim request ${req.requestId} as ${user.userId}?`
                          )
                        }
                        disabled={!canClaim || Boolean(busyAction)}
                        className={
                          req.assignedCoordinatorId
                            ? "px-3.5 py-2 rounded-lg border border-teal-500/35 bg-teal-950/25 text-teal-200 text-xs sm:text-sm font-semibold disabled:opacity-75"
                            : "px-4 py-2 rounded-lg bg-[#2CA8A0] text-[#07111E] text-xs sm:text-sm font-bold hover:opacity-90 disabled:opacity-40"
                        }
                      >
                        {req.assignedCoordinatorId ? "C1: Claimed" : "C1: Claim Request"}
                      </button>

                      {canMatch && (
                        <button
                          onClick={() =>
                            void runAction(
                              "Generate Matches",
                              `/api/coordination/requests/${req.requestId}/matches`,
                              { maxCandidates: 5, maxDistanceKm: 100 }
                            )
                          }
                          disabled={Boolean(busyAction)}
                          className="px-4 py-2 rounded-lg bg-[#2CA8A0] text-[#07111E] text-xs sm:text-sm font-bold hover:opacity-90 disabled:opacity-40"
                        >
                          Run Top-5 Matching
                        </button>
                      )}

                      {canApprove && (
                        <button
                          onClick={() =>
                            void runAction(
                              "Approve Selected Donor(s)",
                              `/api/coordination/requests/${req.requestId}/review`,
                              {
                                action: "APPROVE",
                                selectedDonorIds:
                                  selectedIds.length > 0
                                    ? selectedIds
                                    : [req.candidates[0].donorId],
                                notes: "Coordinator approved canonical shortlist selection",
                              }
                            )
                          }
                          disabled={Boolean(busyAction) || selectedIds.length === 0}
                          className="px-4 py-2 rounded-lg bg-emerald-500 text-[#07111E] text-xs sm:text-sm font-bold hover:bg-emerald-400 disabled:opacity-40"
                        >
                          Approve Selected ({selectedIds.length})
                        </button>
                      )}

                      {canOutreach && (
                        <button
                          onClick={() =>
                            void runAction(
                              "Dispatch Mock & In-App Outreach",
                              `/api/coordination/requests/${req.requestId}/outreach`,
                              {
                                idempotencyKey: `OUTREACH-${req.requestId}-${(
                                  req.approvedCandidateIds || []
                                ).join("-")}`,
                              }
                            )
                          }
                          disabled={Boolean(busyAction)}
                          className="px-4 py-2 rounded-lg bg-[#2CA8A0] text-[#07111E] text-xs sm:text-sm font-bold hover:opacity-90 disabled:opacity-40"
                        >
                          Send Outreach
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
                        className={
                          canComplete
                            ? "px-4 py-2 rounded-lg bg-emerald-500 text-[#07111E] text-xs sm:text-sm font-bold hover:bg-emerald-400 disabled:opacity-40"
                            : "px-3.5 py-2 rounded-lg border border-slate-700 bg-[#07111E] text-slate-400 text-xs sm:text-sm font-semibold disabled:opacity-50"
                        }
                      >
                        Complete Request
                      </button>
                    </div>
                  </div>

                  {/* Primary Clinical Summary Grid: Patient, Blood Group, Units, Hospital */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 rounded-lg border border-slate-800/90 bg-[#07111E]/75 p-3.5 text-xs sm:text-sm">
                    <div className="min-w-0">
                      <div className="text-[11px] uppercase tracking-wider text-slate-400">
                        Patient
                      </div>
                      <div className="font-semibold text-white mt-0.5 truncate">
                        {req.input?.patientName}
                      </div>
                      <div className="font-mono text-xs text-slate-400">{req.input?.patientId}</div>
                    </div>
                    <div>
                      <div className="text-[11px] uppercase tracking-wider text-slate-400">
                        Blood Group
                      </div>
                      <div className="font-mono text-base font-bold text-[#2CA8A0] mt-0.5">
                        {req.input?.bloodGroup}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] uppercase tracking-wider text-slate-400">
                        Units Required
                      </div>
                      <div className="font-semibold text-white mt-0.5">
                        {req.input?.unitsRequired || 1} unit
                        {(req.input?.unitsRequired || 1) === 1 ? "" : "s"}
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-[11px] uppercase tracking-wider text-slate-400">
                        Hospital
                      </div>
                      <div className="font-semibold text-white mt-0.5">
                        {req.input?.hospital || "—"}
                      </div>
                    </div>
                  </div>

                  {/* Quieter Scope & Assignment Metadata */}
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-slate-400 px-1">
                    <span>
                      Org/Site:{" "}
                      <code className="text-slate-300">
                        {req.organizationId || req.orgId || "ORG-DEMO-LOCAL"} /{" "}
                        {req.siteId || "SITE-DEMO-01"}
                      </code>
                    </span>
                    <span>
                      Assigned Coordinator:{" "}
                      <code className="text-slate-300">
                        {req.assignedCoordinatorId || "Unassigned"}
                      </code>
                    </span>
                  </div>
                </div>

                {/* Separated Next Action Callout */}
                <div className="rounded-lg border border-teal-500/40 bg-[#07111E] px-4 py-3.5 text-xs sm:text-sm text-slate-100 leading-relaxed">
                  <strong className="text-[#2CA8A0] uppercase tracking-wider text-xs mr-2">
                    Next Action:
                  </strong>
                  <span>{nextStepHint}</span>
                </div>

                {/* C1–C4 Progress Indicator & Workflow Tabs with Breathing Room */}
                <div className="space-y-4 pt-1">
                  <WorkflowProgressBar status={req.status} />

                  <div
                    role="tablist"
                    aria-label="Request detail sections"
                    className="flex flex-wrap gap-2.5 pt-2 border-b border-slate-800 pb-4"
                  >
                    {detailTabs.map((tab) => {
                      const active = detailTab === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setDetailTab(tab.id)}
                          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-xs sm:text-sm font-semibold transition-colors ${
                            active
                              ? "bg-[#2CA8A0] text-[#07111E]"
                              : "border border-slate-800 bg-[#07111E] text-slate-300 hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2CA8A0]"
                          }`}
                        >
                          {tab.icon}
                          <span>{tab.label}</span>
                          {tab.badge ? (
                            <span className="px-1.5 py-0.5 rounded-full bg-amber-400 text-[#07111E] text-[10px] font-bold">
                              {tab.badge}
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Active Tab Content */}
                {detailTab === "shortlist" && (
                  <div className="border border-slate-800 rounded-lg p-4 bg-[#07111E] space-y-3 text-xs sm:text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-100">
                        Canonical Top-5 Shortlist &amp; Responses ({(req.candidates || []).length})
                      </span>
                      {canApprove && (req.candidates || []).length > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedByReq((prev) => ({
                              ...prev,
                              [req.requestId]: [req.candidates[0].donorId],
                            }))
                          }
                          className="text-xs text-teal-300 underline hover:text-teal-200"
                        >
                          Select #1 Donor Only
                        </button>
                      )}
                    </div>
                    {(req.candidates || []).length === 0 ? (
                      isAntibodyReview ? (
                        <div className="space-y-3 rounded-lg border border-amber-500/40 bg-amber-950/25 p-4 text-amber-100">
                          <div className="font-semibold text-amber-200">
                            Gate 2 Clinical Review Required (Unverified Antibody History)
                          </div>
                          <p className="text-xs sm:text-sm text-slate-200 leading-relaxed">
                            Patient-submitted requests fail closed until a coordinator verifies
                            antibody screening records. Confirm the simulated negative antibody
                            screen below to generate the canonical Top-5 shortlist.
                          </p>
                          <button
                            type="button"
                            disabled={Boolean(busyAction)}
                            onClick={() =>
                              void runAction(
                                "Verify Negative Antibody Screen & Run Matching",
                                `/api/coordination/requests/${req.requestId}/matches`,
                                {
                                  maxCandidates: 5,
                                  maxDistanceKm: 100,
                                  antibodyHistoryStatus: "negative",
                                  antibodyHistory: [],
                                },
                                `Record coordinator-verified negative antibody history for ${req.requestId} and run Top-5 matching?`
                              )
                            }
                            className="px-3.5 py-2 rounded-lg bg-amber-400 text-[#07111E] text-xs font-semibold hover:bg-amber-300 disabled:opacity-40"
                          >
                            Verify Negative Antibody Screen &amp; Run Top-5 Matching
                          </button>
                        </div>
                      ) : (
                        <p className="text-slate-400 text-xs sm:text-sm">
                          No candidate donors attached yet. Click <strong>Run Top-5 Matching</strong>{" "}
                          above to score eligible Hyderabad donors.
                        </p>
                      )
                    ) : (
                      <ul className="space-y-2">
                        {req.candidates.map((c: any, idx: number) => (
                          <li
                            key={c.donorId}
                            className="flex flex-wrap items-center justify-between gap-2 border border-slate-800/80 rounded-lg px-3 py-2.5 bg-[#0B1626]"
                          >
                            <label className="flex items-center gap-3 cursor-pointer text-xs sm:text-sm min-w-0">
                              {canApprove && (
                                <span className="relative inline-flex items-center justify-center shrink-0">
                                  <input
                                    type="checkbox"
                                    checked={selectedIds.includes(c.donorId)}
                                    onChange={() =>
                                      toggleDonorSelection(req.requestId, c.donorId)
                                    }
                                    className="peer appearance-none h-4 w-4 rounded border border-slate-500 bg-[#0A1628] checked:bg-[#2CA8A0] checked:border-[#2CA8A0] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2CA8A0] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0B1626] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer transition-colors"
                                  />
                                  <Check className="pointer-events-none absolute w-3 h-3 text-[#07111E] stroke-[3] opacity-0 peer-checked:opacity-100" />
                                </span>
                              )}
                              <span className="text-slate-200">
                                <strong className="text-teal-300">#{idx + 1}</strong>{" "}
                                <code className="text-slate-300">{c.donorId}</code> ·{" "}
                                <strong>{c.donorName}</strong> ({c.bloodGroup}) ·{" "}
                                {typeof c.distanceKm === "number"
                                  ? `${c.distanceKm.toFixed(1)} km`
                                  : "—"}{" "}
                                · P={c.compositeScore}
                                {c.mlStatusLabel && (
                                  <span className="ml-1.5 text-[11px] text-slate-400">
                                    [Exp. ML: {c.mlStatusLabel}
                                    {c.mlDonorStatusScore != null
                                      ? ` ${c.mlDonorStatusScore}%`
                                      : ""}
                                    ]
                                  </span>
                                )}
                              </span>
                            </label>
                            <span
                              className={`px-2.5 py-0.5 rounded text-xs font-semibold ${
                                c.responseStatus === "ACCEPTED"
                                  ? "bg-emerald-500/20 text-emerald-200"
                                  : c.responseStatus === "DECLINED"
                                  ? "bg-rose-500/20 text-rose-200"
                                  : "bg-slate-800 text-teal-200"
                              }`}
                            >
                              {c.responseStatus}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                {detailTab === "appointment" &&
                  (acceptedDonors.length > 0 ? (
                    <CoordinatorAppointmentSection
                      requestId={req.requestId}
                      acceptedDonors={acceptedDonors}
                      defaultHospital={req.input?.hospital || "Apollo Hospitals Jubilee Hills"}
                      existingAppointment={reqAppts[0]}
                      busy={Boolean(busyAction)}
                      onSaveAppointment={(payload) =>
                        runAction(
                          "Save Appointment & Preparation Details",
                          `/api/coordination/requests/${encodeURIComponent(req.requestId)}/appointment`,
                          payload
                        )
                      }
                    />
                  ) : (
                    <div className="border border-slate-800 rounded-lg p-5 bg-[#07111E] text-xs sm:text-sm text-slate-300">
                      Appointment scheduling &amp; hospital preparation instructions become available
                      once at least one shortlisted donor accepts outreach.
                    </div>
                  ))}

                {detailTab === "lab" && (
                  <CoordinatorPreLabReportsSection
                    requestId={req.requestId}
                    assignedCoordinatorId={req.assignedCoordinatorId}
                    currentCoordinatorId={user.userId}
                    reports={reqReports}
                    busy={Boolean(busyAction)}
                    onSubmitDecision={(reportId, decision, decisionNotes) =>
                      runAction(
                        `Coordinator Pre-Lab Decision (${decision})`,
                        `/api/coordination/requests/${encodeURIComponent(
                          req.requestId
                        )}/pre-lab/${encodeURIComponent(reportId)}/decision`,
                        { decision, decisionNotes }
                      )
                    }
                  />
                )}

                {detailTab === "units" && (
                  <div className="border border-slate-800 rounded-lg p-4 bg-[#07111E] space-y-3 text-xs sm:text-sm">
                    <div className="font-semibold text-slate-100">
                      Simulated Clinical Units ({units.length} collected · {authorizedUnits.length}{" "}
                      authorized)
                    </div>
                    {units.length === 0 ? (
                      <p className="text-slate-400">
                        Awaiting C2 Blood Centre donation recording and C3 authorization.
                      </p>
                    ) : (
                      <ul className="space-y-2">
                        {units.map((u: any) => (
                          <li
                            key={u.clinicalEventId}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0B1626] px-3 py-2"
                          >
                            <code className="text-teal-300 font-semibold">{u.unitId}</code>
                            <span className="text-slate-300">
                              Donor {u.donorId} · {u.collectedUnits} unit
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </article>
            </div>
          );
        })()
      ) : (
        /* Queue Overview + Compact Queue List View */
        <div className="space-y-5">
          {/* Persistent Coordinator In-App Notifications */}
          <InAppNotificationPanel
            title="Assigned Coordinator Notification Center"
            notifications={notifications}
            unreadCount={unreadCount}
            loading={notificationLoading}
            pollError={pollError}
            actionError={actionError}
            lastSyncedAt={lastSyncedAt}
            markingId={markingId}
            onRefresh={() => void refreshNotifications()}
            onMarkAsRead={(id) => void markAsRead(id)}
            onMarkAllAsRead={() => void markAllAsRead()}
            onInspectNotification={(notif) => {
              if (!notif.isRead) void markAsRead(notif.notificationId);
              const target = requests.find((r) => r.requestId === notif.requestId);
              if (target) {
                openRequestDetail(
                  target,
                  notif.type === "PRE_LAB_REPORT" ? "lab" : "shortlist"
                );
              } else {
                setSelectedRequestId(notif.requestId);
                setDetailTab(notif.type === "PRE_LAB_REPORT" ? "lab" : "shortlist");
              }
            }}
          />

          {/* Queue Selector Cards */}
          <section aria-label="Coordinator queues" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold uppercase tracking-wider text-slate-300">
                Coordination Queues
              </h3>
              <button
                type="button"
                onClick={() => setActiveQueue("ALL")}
                className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${
                  activeQueue === "ALL"
                    ? "bg-[#2CA8A0] text-[#07111E]"
                    : "border border-slate-700 bg-[#0B1626] text-slate-300 hover:bg-slate-800"
                }`}
              >
                All Requests ({requests.length})
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {COORDINATOR_QUEUES.map((queue) => {
                const count = queueCounts[queue.key] || 0;
                const isSelected = activeQueue === queue.key;
                return (
                  <button
                    key={queue.key}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => setActiveQueue(queue.key)}
                    className={`text-left rounded-xl p-4 border transition-colors ${
                      isSelected
                        ? "border-[#2CA8A0] bg-[#0D2332] shadow-md shadow-teal-950/30"
                        : "border-slate-800 bg-[#0B1626] hover:border-slate-700 hover:bg-[#0E1B2E]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold uppercase tracking-wider text-teal-300">
                        {queue.label}
                      </span>
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-sm font-bold ${
                          isSelected
                            ? "bg-[#2CA8A0] text-[#07111E]"
                            : "bg-slate-800 text-white"
                        }`}
                      >
                        {count}
                      </span>
                    </div>
                    <p className="text-xs text-slate-300 mt-2 leading-relaxed">
                      {queue.description}
                    </p>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Compact Selected Queue Request List */}
          <section
            aria-label="Selected queue requests"
            className="border border-slate-800 bg-[#0B1626] rounded-xl p-4 sm:p-5 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800">
              <div className="flex items-center gap-2">
                <ClipboardList className="w-4 h-4 text-[#2CA8A0]" />
                <h3 className="text-base font-bold text-white">
                  {activeQueueMeta.label} ({filteredRequests.length})
                </h3>
              </div>
              <span className="text-xs text-slate-400">{activeQueueMeta.description}</span>
            </div>

            {loading ? (
              <div className="py-6 text-sm text-slate-300">Loading demo request queue...</div>
            ) : requests.length === 0 ? (
              <div className="py-6 text-sm text-slate-300">
                No demo requests found in <code>raksha_demo</code>. Use &quot;+ New Demo Request
                (O+ Hyderabad)&quot; above.
              </div>
            ) : filteredRequests.length === 0 ? (
              <div className="py-6 text-sm text-slate-300 flex flex-wrap items-center justify-between gap-3">
                <span>No requests are currently in {activeQueueMeta.label}.</span>
                <button
                  type="button"
                  onClick={() => setActiveQueue("ALL")}
                  className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs font-semibold text-teal-300 hover:bg-slate-800"
                >
                  Show All Requests ({requests.length})
                </button>
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredRequests.map((req) => {
                  const reqReports = reportsByReq[req.requestId] || [];
                  const nextSummary = getCoordinatorNextActionSummary(req, reqReports);
                  const pendingReports = reqReports.filter((rp: any) => !rp.coordinatorDecision).length;
                  return (
                    <div
                      key={req.requestId}
                      className="rounded-xl border border-slate-800 bg-[#07111E] hover:border-slate-700 p-4 sm:p-5 space-y-3.5"
                    >
                      {/* Clean Row Header: Request ID + Status first, Open button on right */}
                      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
                        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                          <span className="font-mono text-sm sm:text-base font-bold text-white">
                            {req.requestId}
                          </span>
                          <span
                            className={`px-2.5 py-0.5 rounded-md text-[11px] font-semibold ${getStatusPillClass(
                              req.status
                            )}`}
                          >
                            {req.status}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-md text-[11px] font-semibold ${getUrgencyPillClass(
                              req.input?.urgency
                            )}`}
                          >
                            {req.input?.urgency || "ROUTINE"}
                          </span>
                          {pendingReports > 0 && (
                            <span className="px-2 py-0.5 rounded-md bg-amber-500/20 border border-amber-500/35 text-amber-200 text-[11px] font-semibold">
                              Pre-Lab Review Needed
                            </span>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => openRequestDetail(req)}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#2CA8A0] text-[#07111E] text-xs sm:text-sm font-bold hover:opacity-90 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2CA8A0]"
                        >
                          Open Request
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </div>

                      {/* Primary Clinical Grid: Patient, Blood Group, Units, Hospital */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs sm:text-sm">
                        <div className="min-w-0">
                          <div className="text-[11px] uppercase tracking-wider text-slate-400">
                            Patient
                          </div>
                          <div className="text-slate-100 font-semibold truncate">
                            {req.input?.patientName}{" "}
                            <span className="font-mono text-xs text-slate-400">
                              ({req.input?.patientId})
                            </span>
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] uppercase tracking-wider text-slate-400">
                            Blood Group
                          </div>
                          <div className="font-mono font-bold text-[#2CA8A0]">
                            {req.input?.bloodGroup}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] uppercase tracking-wider text-slate-400">
                            Units
                          </div>
                          <div className="text-slate-100 font-semibold">
                            {req.input?.unitsRequired || 1} unit
                            {(req.input?.unitsRequired || 1) === 1 ? "" : "s"}
                          </div>
                        </div>
                        <div className="min-w-0">
                          <div className="text-[11px] uppercase tracking-wider text-slate-400">
                            Hospital
                          </div>
                          <div className="text-slate-200 truncate">
                            {req.input?.hospital || "—"}
                          </div>
                        </div>
                      </div>

                      {/* Quieter Metadata + Separated Next Action */}
                      <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs">
                        <div className="text-slate-400 flex flex-wrap items-center gap-x-4 gap-y-1">
                          <span>
                            Org/Site:{" "}
                            <code className="text-slate-300">
                              {req.organizationId || req.orgId || "ORG-DEMO-LOCAL"} /{" "}
                              {req.siteId || "SITE-DEMO-01"}
                            </code>
                          </span>
                          <span>
                            Assigned:{" "}
                            <code className="text-slate-300">
                              {req.assignedCoordinatorId || "Unassigned"}
                            </code>
                          </span>
                        </div>
                        <div className="rounded-md border border-teal-500/30 bg-[#0B1626] px-3 py-1.5 text-slate-200">
                          <strong className="text-[#2CA8A0] uppercase tracking-wider text-[11px] mr-1.5">
                            Next Action:
                          </strong>
                          <span>{nextSummary}</span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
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
      subtitle="Claim incoming requests (C1), select canonical top-5 donors & dispatch outreach, schedule preparation details, and review read-only pre-lab reports."
    >
      {(user) => <CoordinatorWorkspaceContent user={user} />}
    </DemoWorkspaceShell>
  );
}
