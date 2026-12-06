export interface DemoTimelineRequestItem {
  requestId: string;
  bloodGroup: string;
  hospital: string;
  urgency: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  demoRunId?: string;
  demoRunStartedAt?: string;
  events: Array<{
    eventId: string;
    milestone: string;
    label: string;
    description: string;
    timestamp: string;
  }>;
}

function parseTs(value?: string): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Deterministically orders demo timeline requests so the most recent persisted
 * demo run (preferring demoRunStartedAt, then updatedAt, then createdAt) is
 * selected as latestRun and all remaining runs are placed in previousRuns.
 */
export function partitionDemoTimelineRequests<T extends DemoTimelineRequestItem>(
  requests: T[]
): { latestRun: T | null; previousRuns: T[] } {
  if (!Array.isArray(requests) || requests.length === 0) {
    return { latestRun: null, previousRuns: [] };
  }

  const sorted = [...requests].sort((a, b) => {
    const aRunTs = parseTs(a.demoRunStartedAt) || parseTs(a.updatedAt) || parseTs(a.createdAt);
    const bRunTs = parseTs(b.demoRunStartedAt) || parseTs(b.updatedAt) || parseTs(b.createdAt);
    if (bRunTs !== aRunTs) return bRunTs - aRunTs;

    const bUpdated = parseTs(b.updatedAt);
    const aUpdated = parseTs(a.updatedAt);
    if (bUpdated !== aUpdated) return bUpdated - aUpdated;

    const bCreated = parseTs(b.createdAt);
    const aCreated = parseTs(a.createdAt);
    if (bCreated !== aCreated) return bCreated - aCreated;

    return a.requestId.localeCompare(b.requestId);
  });

  return {
    latestRun: sorted[0] ?? null,
    previousRuns: sorted.slice(1),
  };
}

export function describeWorkflowStage(status?: string): string {
  switch ((status || "").toUpperCase()) {
    case "COMPLETED":
      return "C4 Complete — Transfusion Fulfilled";
    case "ACCEPTED_FULFILLED":
      return "C2/C3 Clinical Processing (Donor Accepted)";
    case "PARTIALLY_ACCEPTED":
      return "C1/C2 Partial Donor Acceptance";
    case "AWAITING_RESPONSES":
      return "C1 Outreach — Awaiting Donor Responses";
    case "CANDIDATE_REVIEW":
      return "C1 Coordinator Candidate Review";
    case "MATCHING":
      return "C1 Matching in Progress";
    case "ESCALATED":
      return "Escalated for Coordinator Action";
    case "CANCELLED":
      return "Cancelled";
    case "CREATED":
      return "C1 Queued — Pending Coordinator Claim";
    default:
      return status || "Unknown Stage";
  }
}
