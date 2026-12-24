/**
 * RAKSHAI COORDINATION DASHBOARD UI HELPERS
 * 
 * Pure functions for PII masking, date formatting, badge styling,
 * metrics aggregation, and query filtering.
 */

import type { RequestStatus, UrgencyLevel } from "./types.ts";

export function maskPhoneNumber(phone?: string): string {
  if (!phone) return "—";
  if (phone.includes("*")) return phone;
  const cleaned = phone.trim();
  if (cleaned.length < 8) return "***";
  return cleaned.substring(0, 5) + " *** " + cleaned.slice(-3);
}

export function formatDateTime(isoString?: string): string {
  if (!isoString) return "—";
  try {
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return isoString;
    return d.toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: true,
    });
  } catch {
    return isoString;
  }
}

export function getStatusBadge(status: RequestStatus) {
  switch (status) {
    case "CREATED":
      return { label: "Created", bg: "bg-blue-900/30", text: "text-blue-400", border: "border-blue-500/40" };
    case "MATCHING":
      return { label: "Matching", bg: "bg-purple-900/30", text: "text-purple-400", border: "border-purple-500/40" };
    case "PENDING_COORDINATOR_REVIEW":
      return { label: "Review Required", bg: "bg-amber-900/30", text: "text-amber-400", border: "border-amber-500/40" };
    case "COORDINATOR_APPROVED":
      return { label: "Approved", bg: "bg-emerald-900/30", text: "text-emerald-400", border: "border-emerald-500/40" };
    case "COORDINATOR_REJECTED":
      return { label: "Rejected", bg: "bg-rose-900/30", text: "text-rose-400", border: "border-rose-500/40" };
    case "OUTREACH_PENDING":
      return { label: "Outreach Pending", bg: "bg-cyan-900/30", text: "text-cyan-400", border: "border-cyan-500/40" };
    case "OUTREACH_IN_PROGRESS":
      return { label: "Outreach Active", bg: "bg-teal-900/30", text: "text-teal-400", border: "border-teal-500/40" };
    case "AWAITING_RESPONSES":
      return { label: "Awaiting Responses", bg: "bg-indigo-900/30", text: "text-indigo-400", border: "border-indigo-500/40" };
    case "PARTIALLY_ACCEPTED":
      return { label: "Partially Accepted", bg: "bg-amber-900/30", text: "text-amber-300", border: "border-amber-400/40" };
    case "ACCEPTED_FULFILLED":
      return { label: "Fulfilled", bg: "bg-green-900/30", text: "text-green-400", border: "border-green-500/40" };
    case "ESCALATED":
      return { label: "Escalated", bg: "bg-red-900/40", text: "text-red-400", border: "border-red-500/60" };
    case "COMPLETED":
      return { label: "Completed", bg: "bg-zinc-800", text: "text-zinc-300", border: "border-zinc-700" };
    case "CANCELLED":
      return { label: "Cancelled", bg: "bg-gray-800", text: "text-gray-400", border: "border-gray-700" };
    default:
      return { label: status, bg: "bg-gray-800", text: "text-gray-400", border: "border-gray-700" };
  }
}

export function getUrgencyBadge(urgency?: UrgencyLevel) {
  switch (urgency) {
    case "CRITICAL":
      return { label: "CRITICAL", bg: "bg-red-900/40", text: "text-red-400", border: "border-red-500/50" };
    case "URGENT":
      return { label: "URGENT", bg: "bg-amber-900/40", text: "text-amber-400", border: "border-amber-500/50" };
    case "ROUTINE":
    default:
      return { label: "ROUTINE", bg: "bg-blue-900/30", text: "text-blue-400", border: "border-blue-500/30" };
  }
}

export type CoordinatorQueueKey =
  | "NEW_UNCLAIMED"
  | "AWAITING_DONOR_RESPONSE"
  | "AWAITING_LAB_REVIEW"
  | "COMPLETED";

export const COORDINATOR_QUEUES: Array<{
  key: CoordinatorQueueKey;
  label: string;
  description: string;
}> = [
  {
    key: "NEW_UNCLAIMED",
    label: "New / Unclaimed",
    description: "Unclaimed requests, matching, Gate 2 review, and outreach prep",
  },
  {
    key: "AWAITING_DONOR_RESPONSE",
    label: "Awaiting Donor Response",
    description: "Outreach sent — waiting for donor accept or decline",
  },
  {
    key: "AWAITING_LAB_REVIEW",
    label: "Awaiting Lab / Review",
    description: "Donor accepted — appointment, lab report PDF review, and C3 release",
  },
  {
    key: "COMPLETED",
    label: "Completed",
    description: "Fulfilled, cancelled, or closed requests",
  },
];

export function classifyCoordinatorQueue(req: {
  status?: string;
  assignedCoordinatorId?: string;
}): CoordinatorQueueKey {
  const status = String(req?.status || "").toUpperCase();
  if (status === "COMPLETED" || status === "CANCELLED" || status === "COORDINATOR_REJECTED") {
    return "COMPLETED";
  }
  if (!req?.assignedCoordinatorId) {
    return "NEW_UNCLAIMED";
  }
  if (
    status === "OUTREACH_IN_PROGRESS" ||
    status === "AWAITING_RESPONSES" ||
    status === "PARTIALLY_ACCEPTED"
  ) {
    return "AWAITING_DONOR_RESPONSE";
  }
  if (status === "ACCEPTED_FULFILLED" || status === "ESCALATED") {
    return "AWAITING_LAB_REVIEW";
  }
  return "NEW_UNCLAIMED";
}

export function computeCoordinatorQueueCounts(
  requests: Array<{ status?: string; assignedCoordinatorId?: string }>
): Record<CoordinatorQueueKey, number> & { ALL: number } {
  const counts: Record<CoordinatorQueueKey, number> & { ALL: number } = {
    ALL: requests.length,
    NEW_UNCLAIMED: 0,
    AWAITING_DONOR_RESPONSE: 0,
    AWAITING_LAB_REVIEW: 0,
    COMPLETED: 0,
  };
  for (const r of requests) {
    counts[classifyCoordinatorQueue(r)] += 1;
  }
  return counts;
}

export function getCoordinatorNextActionSummary(
  req: {
    status?: string;
    assignedCoordinatorId?: string;
    candidates?: any[];
    clinicalMatchingStatus?: { status?: string };
    clinicalEvents?: any[];
  },
  reports: any[] = []
): string {
  const status = String(req?.status || "").toUpperCase();
  if (status === "COMPLETED") return "Completed — C1–C4 milestones finalized";
  if (status === "CANCELLED") return "Cancelled";
  if (status === "COORDINATOR_REJECTED") return "Rejected by coordinator";

  if (!req?.assignedCoordinatorId) {
    return "Claim request (C1: Claim Request)";
  }
  const isAntibodyReview =
    status === "PENDING_COORDINATOR_REVIEW" &&
    (req.clinicalMatchingStatus?.status === "REVIEW" ||
      req.clinicalMatchingStatus?.status === "BLOCKED");
  if (isAntibodyReview) {
    return "Verify antibody screen & run matching";
  }
  if (status === "CREATED" || status === "MATCHING") {
    return "Run Top-5 Matching";
  }
  if (status === "PENDING_COORDINATOR_REVIEW" && (req.candidates || []).length > 0) {
    return "Approve selected donor(s)";
  }
  if (status === "COORDINATOR_APPROVED" || status === "OUTREACH_PENDING") {
    return "Send outreach to approved donor";
  }
  if (status === "OUTREACH_IN_PROGRESS" || status === "AWAITING_RESPONSES" || status === "PARTIALLY_ACCEPTED") {
    return "Awaiting donor Accept / Decline";
  }
  const pendingDecisions = (reports || []).filter((rp) => !rp?.coordinatorDecision).length;
  if (pendingDecisions > 0) {
    return "Review Pre-Lab PDF & record decision";
  }
  const authorizedUnits = (req.clinicalEvents || []).filter((e) => e.type === "UNIT_AUTHORIZED");
  if ((status === "ACCEPTED_FULFILLED" || status === "ESCALATED") && authorizedUnits.length > 0) {
    return "Complete Request (C3 release ready)";
  }
  if (status === "ACCEPTED_FULFILLED") {
    return "Schedule appointment / await Lab pre-lab report";
  }
  return "Monitor workflow";
}
