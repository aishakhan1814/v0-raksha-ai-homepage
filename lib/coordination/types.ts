/**
 * RAKSHAI BLOOD REQUEST COORDINATION WORKFLOW - TYPES & CONTRACTS
 * 
 * Strict lifecycle states, valid state transitions, audit event definitions,
 * and notification interfaces for care-coordination and donor outreach.
 */

export type RequestStatus =
  | "CREATED"
  | "MATCHING"
  | "PENDING_COORDINATOR_REVIEW"
  | "COORDINATOR_APPROVED"
  | "COORDINATOR_REJECTED"
  | "OUTREACH_PENDING"
  | "OUTREACH_IN_PROGRESS"
  | "AWAITING_RESPONSES"
  | "PARTIALLY_ACCEPTED"
  | "ACCEPTED_FULFILLED"
  | "ESCALATED"
  | "COMPLETED"
  | "CANCELLED";

export type DonorResponseStatus =
  | "PENDING"
  | "ACCEPTED"
  | "DECLINED"
  | "DEFERRED"
  | "TIMED_OUT"
  | "OPTED_OUT";

export type CandidateTier = "PRIMARY" | "BACKUP";

export type CandidateTerminalReason =
  | "DECLINED"
  | "DEFERRED"
  | "TIMED_OUT"
  | "SCREENING_FAILED";

export type NotificationChannel = "SMS" | "WHATSAPP" | "EMAIL";

export type NotificationDeliveryStatus =
  | "PENDING"
  | "IN_PROGRESS"
  | "SENT"
  | "DELIVERED"
  | "FAILED"
  | "AMBIGUOUS"
  | "RETRYING";

export type UrgencyLevel = "ROUTINE" | "URGENT" | "CRITICAL";

export interface BloodRequestInput {
  patientId: string;
  patientName: string;
  bloodGroup: string;
  city: string;
  latitude?: number;
  longitude?: number;
  unitsRequired?: number;
  urgency?: UrgencyLevel;
  diagnosis?: string;
  hospital: string;
  hematologist?: string;
  antibodyHistory?: string[];
  antibodyHistoryStatus?: "recorded" | "negative" | "none" | "not_recorded" | "unknown" | "unresolved";
  antibodyHistorySource?: "coordinator_recorded" | "clinician_verified" | "patient_self_reported" | "not_recorded" | "unknown";
  targetTransfusionDate?: string;
  organizationId?: string;
  orgId?: string;
  siteId?: string;
}

export type EligibilityDecision = "PASS" | "EXCLUDE" | "REVIEW";

export type ReviewReasonCode =
  | "MISSING_DONATION_HISTORY"
  | "INVALID_DONATION_HISTORY"
  | "INCONSISTENT_DONATION_HISTORY"
  | "UNKNOWN_DONOR_ANTIGENS"
  | "UNRESOLVED_PATIENT_ANTIBODY_HISTORY"
  | "MISSING_PRELIMINARY_ELIGIBILITY"
  | "UNKNOWN_DONOR_CONSENT";

export interface DonorCandidate {
  donorId: string;
  donorName: string; // Redacted when logged or exposed to non-coordinators
  bloodGroup: string;
  city: string;
  distanceKm: number;
  isAboCompatible: boolean;
  isAntigenCompatible: boolean;
  alloimmunizationRisk: "LOW" | "MODERATE" | "HIGH";
  eligibilityDecision?: EligibilityDecision;
  preliminaryEligibilitySource?: "clinician_verified" | "self_reported_only";
  requiresClinicalScreening?: boolean;
  compositeScore: number; // Operational distance priority score P = 100 * (1 - d/R), clamped 0..100
  operationalPriorityScore?: number;
  searchRadiusKm?: number;
  clinicalScore?: number; // Deprecated alias; operational distance score is stored in operationalPriorityScore
  mlDonorStatusScore?: number; // Experimental ML active-retention score (0 - 100); display only, never affects ranking
  mlActiveProbability?: number; // Raw probabilities.active (0 - 1)
  mlStatusLabel?: "Active" | "Inactive";
  mlModelVersion?: string;
  mlAssistiveApplied?: boolean;
  daysSinceLastDonation: number | null;
  activityStatus: "ACTIVE" | "INACTIVE" | "FIRST_TIME" | "REVIEW";
  selectedForOutreach: boolean;
  responseStatus: DonorResponseStatus;
  tier?: CandidateTier;
  terminalReason?: CandidateTerminalReason;
  respondedAt?: string;
  rawPhone?: string; // Stored securely server-side only
  responseChannel?: "SMS" | "WHATSAPP" | "SIMULATED" | "PORTAL";
  isSimulated?: boolean;
}

export interface DonorReviewCandidate {
  donorId: string;
  donorName: string;
  bloodGroup: string;
  city: string;
  distanceKm: number;
  eligibilityDecision: "REVIEW";
  reviewReasons: ReviewReasonCode[];
  reviewDetails: string[];
  daysSinceLastDonation: number | null;
}

export interface AuditEvent {
  eventId: string;
  timestamp: string; // ISO 8601
  fromStatus: RequestStatus;
  toStatus: RequestStatus;
  action: string;
  actorRole: "coordinator" | "blood_centre" | "lab" | "patient" | "system" | "donor";
  actorId: string;
  reason?: string;
  metadata?: Record<string, any>;
}

export interface NotificationRecord {
  notificationId: string;
  idempotencyKey: string;
  requestId: string;
  donorId: string;
  channel: NotificationChannel;
  destinationMasked: string; // e.g. "+91 98*** **321" (never raw PII)
  messageBody?: string;
  deliveryStatus: NotificationDeliveryStatus;
  sentAt: string;
  deliveredAt?: string;
  retryCount: number;
  maxRetries: number;
  provider: "mock" | "aws_sns";
  providerMessageId?: string;
  error?: string;
}

export interface InboundWebhookRecord {
  id: string;
  timestamp: string;
  channel: "SMS" | "WHATSAPP";
  provider: string;
  providerMessageId: string;
  fromPhoneMasked: string;
  rawMessage: string;
  normalizedResponse: "ACCEPTED" | "DECLINED" | "DEFER" | "HELP" | "OPT_OUT" | "UNKNOWN";
  donorId?: string;
  status: "PROCESSED" | "IGNORED_DUPLICATE" | "INVALID" | "REJECTED_UNMATCHED";
  error?: string;
  isSimulated?: boolean;
}

export interface DonorOptOutRecord {
  donorId?: string;
  phoneNormalized: string;
  phoneMasked: string;
  optedOutAt: string; // ISO 8601
  channel: "SMS" | "WHATSAPP" | "SYSTEM";
  reason?: string;
}

export interface WebhookDedupRecord {
  providerMessageId: string;
  timestamp: number;
  createdAt?: string | Date;
  metadata?: Record<string, any>;
}

export interface IdempotencyRecord {
  key: string;
  data: any;
  createdAt?: string | Date;
  timestamp?: number;
}

export interface HospitalClinicalEvent {
  clinicalEventId: string;
  type: "SCREENING" | "DONATION" | "CROSSMATCH" | "UNIT_AUTHORIZED";
  requestId: string;
  donorId: string;
  outcome?: "PASSED" | "FAILED";
  deferralReason?: string;
  unitId?: string;
  collectedUnits?: number;
  collectedAt?: string;
  compatible?: boolean;
  notes?: string;
  transfusionScheduledAt?: string;
  recordedBy: string;
  recordedByRole: "coordinator" | "blood_centre" | "lab";
  organizationId?: string;
  orgId?: string;
  siteId?: string;
  verifiedAt: string; // ISO 8601
}

export interface CollectedUnitRecord {
  unitId: string;
  donorId: string;
  collectedUnits: number;
  collectedAt: string;
  recordedBy: string;
  recordedByRole: "coordinator" | "blood_centre";
  clinicalEventId: string;
  status?: "COLLECTED" | "COMPATIBLE" | "QUARANTINED" | "AUTHORIZED";
}

export interface BloodRequestRecord {
  requestId: string;
  status: RequestStatus;
  organizationId?: string;
  orgId?: string;
  siteId?: string;
  isDemo?: boolean;
  demoLabel?: string;
  isSynthetic?: boolean;
  syntheticEnvironment?: string;
  input: BloodRequestInput;
  candidates: DonorCandidate[];
  backupCandidates?: DonorCandidate[];
  reviewCandidates?: DonorReviewCandidate[];
  clinicalMatchingStatus?: { status: "READY" } | { status: "BLOCKED" | "REVIEW"; reason: "antibody_history_not_recorded" | "unresolved_patient_antibody_history"; unsupportedAntibodies?: string[] };
  mlPrioritization?:
    | { status: "APPLIED"; modelVersion: string }
    | { status: "UNAVAILABLE"; reason: string };
  approvedCandidateIds: string[];
  assignedCoordinatorId?: string;
  assignedCoordinatorName?: string;
  assignedAt?: string;
  requiredDonors: number;
  acceptedDonorsCount: number;
  declinedDonorsCount: number;
  outreachDispatchedAt?: string;
  responseDeadline?: string;
  isEscalated: boolean;
  escalationReason?: string;
  escalatedAt?: string;
  auditTrail: AuditEvent[];
  notifications: NotificationRecord[];
  clinicalEvents?: HospitalClinicalEvent[];
  collectedUnits?: CollectedUnitRecord[];
  unitAuthorized?: boolean;
  authorizedUnitId?: string;
  authorizedUnitIds?: string[];
  authorizedBy?: string;
  authorizedAt?: string;
  transfusionScheduledAt?: string;
  inboundResponses?: InboundWebhookRecord[];
  lastResponseAt?: string;
  invalidResponsesCount?: number;
  duplicateWebhookCount?: number;
  createdAt: string;
  updatedAt: string;
}

export type TransfusionCycleStatus = "ACTIVE" | "PAUSED";

export interface TransfusionCycleInput {
  patientId: string;
  frequencyDays: number;
  unitsRequired?: number;
  nextTransfusionDate: string; // YYYY-MM-DD (UTC)
  hospitalId?: string;
  hospitalName?: string;
  urgency?: UrgencyLevel;
  notes?: string;
}

export interface TransfusionCycleRecord {
  cycleId: string;
  patientId: string;
  organizationId?: string;
  orgId?: string;
  siteId?: string;
  frequencyDays: number;
  unitsRequired: number;
  nextTransfusionDate: string; // YYYY-MM-DD (UTC)
  hospitalId?: string;
  hospitalName?: string;
  urgency: UrgencyLevel;
  status: TransfusionCycleStatus;
  lastDraftedDueDate?: string; // YYYY-MM-DD (UTC)
  lastDraftRequestId?: string; // REQ-CYCLE-{patientId}-{dueDate}
  lastDraftedAt?: string; // ISO 8601
  notes?: string;
  createdBy: string;
  updatedBy?: string;
  createdAt: string;
  updatedAt: string;
}

export const AuditEvent = {};
export const BloodRequestRecord = {};
export const DonorCandidate = {};
export const BloodRequestInput = {};
export const NotificationRecord = {};
export const InboundWebhookRecord = {};
export const RequestStatus = {};
export const DonorResponseStatus = {};
export const NotificationChannel = {};
export const NotificationDeliveryStatus = {};
export const UrgencyLevel = {};

/**
 * Deterministic Lifecycle State Transition Matrix
 * Guarantees no illegal skips or invalid backward jumps.
 */
export const VALID_TRANSITIONS: Record<RequestStatus, RequestStatus[]> = {
  CREATED: ["MATCHING", "CANCELLED"],
  MATCHING: ["PENDING_COORDINATOR_REVIEW", "CANCELLED"],
  PENDING_COORDINATOR_REVIEW: [
    "COORDINATOR_APPROVED",
    "COORDINATOR_REJECTED",
    "MATCHING",
    "CANCELLED"
  ],
  COORDINATOR_APPROVED: ["OUTREACH_PENDING", "OUTREACH_IN_PROGRESS", "CANCELLED"],
  COORDINATOR_REJECTED: ["MATCHING", "CANCELLED"],
  OUTREACH_PENDING: ["OUTREACH_IN_PROGRESS", "CANCELLED"],
  OUTREACH_IN_PROGRESS: ["AWAITING_RESPONSES", "CANCELLED"],
  AWAITING_RESPONSES: [
    "PARTIALLY_ACCEPTED",
    "ACCEPTED_FULFILLED",
    "ESCALATED",
    "CANCELLED"
  ],
  PARTIALLY_ACCEPTED: ["ACCEPTED_FULFILLED", "ESCALATED", "CANCELLED"],
  ACCEPTED_FULFILLED: [
    "COMPLETED",
    "ESCALATED",
    "AWAITING_RESPONSES",
    "PARTIALLY_ACCEPTED",
    "CANCELLED"
  ],
  ESCALATED: ["ACCEPTED_FULFILLED", "COMPLETED", "MATCHING", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: []
};

/**
 * Standard ABO compatibility table for RBC transfusion.
 */
export const ABO_COMPATIBILITY_TABLE: Record<string, string[]> = {
  "O-": ["O-", "O+", "A-", "A+", "B-", "B+", "AB-", "AB+"],
  "O+": ["O+", "A+", "B+", "AB+"],
  "A-": ["A-", "A+", "AB-", "AB+"],
  "A+": ["A+", "AB+"],
  "B-": ["B-", "B+", "AB-", "AB+"],
  "B+": ["B+", "AB+"],
  "AB-": ["AB-", "AB+"],
  "AB+": ["AB+"]
};
