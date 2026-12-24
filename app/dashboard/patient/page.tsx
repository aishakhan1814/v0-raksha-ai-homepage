"use client";

import { useState, useEffect, useCallback } from "react";
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  ArrowLeft,
  Bot,
  Calendar,
  CheckCircle2,
  FileBadge2,
  Globe,
  History,
  Info,
  LayoutDashboard,
  LogOut,
  Plus,
  Search,
  Users,
  X,
} from "lucide-react";
import { useLanguage, Language } from "@/context/LanguageContext";
import { endCurrentSession } from "@/lib/client-session";
import { EmailVerificationBanner } from "@/components/raksha/email-verification-banner";
import {
  PatientProgressTimeline,
  type PatientTimelineRequest,
} from "@/components/raksha/patient-timeline";
import {
  PatientBloodRequestForm,
  type PatientProfilePrefill,
} from "@/components/patient/patient-blood-request-form";
import { isLocalDemoClientEnabled } from "@/lib/demo/route-guard";
import {
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Area,
  AreaChart,
} from "recharts";

const DEMO_NAV_ENABLED = isLocalDemoClientEnabled({
  nodeEnv: process.env.NODE_ENV,
  nextPublicDemoMode: process.env.NEXT_PUBLIC_DEMO_MODE,
  nextPublicVercelEnv: process.env.NEXT_PUBLIC_VERCEL_ENV,
});

// ── FONTS ─────────────────────────────────────────────────────────────────────
const FONT_URL =
  "https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,500;0,600;0,700;1,600;1,700&family=DM+Sans:wght@300;400;500;600&family=JetBrains+Mono:wght@400;500&display=swap";

// ── TYPES ─────────────────────────────────────────────────────────────────────
interface CountdownTime {
  d: number;
  h: number;
  m: number;
  s: number;
  valid: boolean;
}
interface HealthPoint {
  month: string;
  hb: number | null;
}
interface HistoryRecord {
  id: string;
  date: string | null;
  units: number | null;
  hemoglobinBefore: number | null;
  hemoglobinAfter: number | null;
  donorId: string | null;
  reaction: boolean | null;
  center: string | null;
  source: string;
  verified: boolean;
}
interface HemoglobinMeasurement {
  id: string;
  value: number | null;
  measurementDate: string | null;
  recordedAt: string | null;
  source: "patient_self_reported" | "legacy_source_unknown";
  verification: "verified" | "unverified";
}
interface Donor {
  id: number;
  initials: string;
  name: string;
  blood: string;
  reliability: number | null;
  donations: number | null;
  status: string;
  primary: boolean;
  city: string;
  matchScore?: number;
  scoreBreakdown?: {
    bloodTypeMatchScore: number;
    cityMatchScore: number;
    recencyScore: number;
    rankingLabel: string;
    explanation: string;
  };
  eligible?: boolean;
}
interface CalendarEvent {
  type: "confirmed" | "outreach" | "unconfirmed" | "past";
  label: string;
}
interface NavItem {
  id: string;
  label: string;
  Icon: typeof LayoutDashboard;
}
interface StatCard {
  label: string;
  value: string | number;
  unit: string;
  color: string;
  note: string;
}

const EMERGENCY_LOCATIONS = [
  {
    id: "jubilee_hills",
    label: "Jubilee Hills, Hyderabad — Apollo Hospitals Jubilee Hills",
    city: "Jubilee Hills, Hyderabad",
    hospital: "Apollo Hospitals Jubilee Hills",
    latitude: 17.4165,
    longitude: 78.4382,
  },
  {
    id: "hyderabad",
    label: "Hyderabad — Nizam's Institute of Medical Sciences",
    city: "Hyderabad",
    hospital: "Nizam's Institute of Medical Sciences, Hyderabad",
    latitude: 17.385,
    longitude: 78.4867,
  },
  {
    id: "kukatpally",
    label: "Kukatpally, Hyderabad — Apollo Clinic Kukatpally",
    city: "Kukatpally, Hyderabad",
    hospital: "Apollo Clinic Kukatpally",
    latitude: 17.4948,
    longitude: 78.3996,
  },
  {
    id: "secunderabad",
    label: "Secunderabad — Yashoda Hospital Secunderabad",
    city: "Secunderabad",
    hospital: "Yashoda Hospital Secunderabad",
    latitude: 17.4399,
    longitude: 78.4983,
  },
];

// ── HELPERS ───────────────────────────────────────────────────────────────────
function useCountdown(targetDate: string): CountdownTime {
  const [t, setT] = useState<CountdownTime>({ d: 0, h: 0, m: 0, s: 0, valid: false });
  useEffect(() => {
    const parsed = targetDate ? Date.parse(targetDate) : Number.NaN;
    if (!Number.isFinite(parsed) || parsed <= Date.now()) {
      setT({ d: 0, h: 0, m: 0, s: 0, valid: false });
      return;
    }
    const tick = () => {
      const diff = parsed - Date.now();
      if (!Number.isFinite(diff) || diff <= 0) {
        setT({ d: 0, h: 0, m: 0, s: 0, valid: false });
        return;
      }
      setT({
        d: Math.floor(diff / 86400000),
        h: Math.floor((diff % 86400000) / 3600000),
        m: Math.floor((diff % 3600000) / 60000),
        s: Math.floor((diff % 60000) / 1000),
        valid: true,
      });
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [targetDate]);
  return t;
}

const pad = (n: number) => String(Math.max(0, Number.isFinite(n) ? n : 0)).padStart(2, "0");

// ── EMPTY INITIAL PROFILE ─────────────────────────────────────────────────────
const PATIENT = {
  id: "",
  name: "",
  age: null as number | null,
  blood: "",
  family: "",
  hospital: "",
  city: "",
  coordinator: "",
  gender: "",
};

const NAV: NavItem[] = [
  { id: "home", label: "Overview", Icon: LayoutDashboard },
  { id: "calendar", label: "Calendar", Icon: Calendar },
  { id: "donors", label: "Eligible Donors", Icon: Users },
  { id: "history", label: "History", Icon: History },
  { id: "tracker", label: "Health Tracker", Icon: Activity },
  { id: "passport", label: "Transfusion Passport", Icon: FileBadge2 },
];

// ── LOGO ──────────────────────────────────────────────────────────────────────
function Logo() {
  return (
    <a
      href="/"
      style={{ display: "flex", alignItems: "center", gap: 10, textDecoration: "none", cursor: "pointer" }}
    >
      <svg
        viewBox="0 0 48 56"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        width="36"
        height="42"
        style={{ flexShrink: 0 }}
      >
        <path d="M24 2L44 11V30C44 43 24 54 24 54C24 54 4 43 4 30V11L24 2Z" fill="#8B1A2A" />
        <path
          d="M24 14C24 14 17 22.5 17 27C17 30.87 20.13 34 24 34C27.87 34 31 30.87 31 27C31 22.5 24 14 24 14Z"
          fill="white"
          opacity="0.95"
        />
        <path d="M16 39Q20 36 24 39Q28 42 32 39" stroke="#2CA8A0" strokeWidth="1.8" strokeLinecap="round" fill="none" />
        <path d="M18 44Q21 41.5 24 44Q27 46.5 30 44" stroke="#E8897A" strokeWidth="1.5" strokeLinecap="round" fill="none" />
      </svg>
      <span style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 20, fontWeight: 700, lineHeight: 1 }}>
        <span style={{ color: "#FAF9F7" }}>Raksha</span>
        <span style={{ color: "#2CA8A0" }}>AI</span>
      </span>
    </a>
  );
}

// ── EMERGENCY MODAL ───────────────────────────────────────────────────────────
function EmergencyModal({
  patient,
  onClose,
  onSubmitted,
}: {
  patient: typeof PATIENT;
  onClose: () => void;
  onSubmitted?: (result: { requestId?: string; status?: string; message?: string }) => Promise<void> | void;
}) {
  const matchedLoc = EMERGENCY_LOCATIONS.find(
    (loc) =>
      loc.city.toLowerCase() === (patient.city || "").trim().toLowerCase() ||
      loc.hospital.toLowerCase() === (patient.hospital || "").trim().toLowerCase()
  );
  const [selectedLocId, setSelectedLocId] = useState(matchedLoc?.id || EMERGENCY_LOCATIONS[0].id);
  const [result, setResult] = useState<{
    requestId?: string;
    status?: string;
    message?: string;
    notifiedCount?: number;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const activeLoc =
    EMERGENCY_LOCATIONS.find((l) => l.id === selectedLocId) || EMERGENCY_LOCATIONS[0];

  const handleSend = async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/request-donor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          patientId: patient.id,
          patientCity: activeLoc.city,
          city: activeLoc.city,
          latitude: activeLoc.latitude,
          longitude: activeLoc.longitude,
          hospital: activeLoc.hospital,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        throw new Error(data.error || "Emergency request could not be submitted");
      }
      const submittedInfo = {
        requestId: data.requestId,
        status: data.status,
        message: data.message,
        notifiedCount:
          typeof data?.notification?.notifiedCount === "number"
            ? data.notification.notifiedCount
            : 0,
      };
      setResult(submittedInfo);
      if (onSubmitted) {
        await onSubmitted(submittedInfo);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Emergency request could not be submitted");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="emergency-modal-title"
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.85)",
        zIndex: 1000,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
      }}
    >
      <div
        style={{
          background: "#111827",
          border: "1px solid #C0152A",
          borderRadius: 12,
          padding: 32,
          maxWidth: 500,
          width: "100%",
        }}
      >
        {!result ? (
          <>
            {error && (
              <p role="alert" style={{ color: "#FCA5A5", marginBottom: 12, fontSize: 13 }}>
                {error}
              </p>
            )}
            <div style={{ marginBottom: 12, color: "#C0152A", display: "flex", alignItems: "center", gap: 8 }}>
              <AlertOctagon size={28} />
              <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.12em", textTransform: "uppercase" }}>
                Urgent Care Protocol
              </span>
            </div>
            <div
              id="emergency-modal-title"
              style={{
                fontFamily: "'Cormorant Garamond', serif",
                fontSize: 26,
                fontWeight: 700,
                color: "#FAF9F7",
                marginBottom: 8,
              }}
            >
              Confirm Emergency Request
            </div>
            <div
              style={{
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 14,
                color: "#9CA3AF",
                marginBottom: 14,
                lineHeight: 1.6,
              }}
            >
              This submits a <strong style={{ color: "#FAF9F7" }}>CRITICAL</strong> coordination
              request for{" "}
              <strong style={{ color: "#FAF9F7" }}>
                {patient.coordinator ? `coordinator ${patient.coordinator}` : "the care coordinator queue"}
              </strong>{" "}
              to review and dispatch to eligible donors.
            </div>
            <div
              style={{
                background: "#0A1628",
                borderRadius: 8,
                padding: "12px 16px",
                marginBottom: 16,
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 12.5,
                color: "#9CA3AF",
                lineHeight: 1.7,
              }}
            >
              <div>
                Patient:{" "}
                <span style={{ color: "#FAF9F7", fontWeight: 600 }}>
                  {patient.name} {patient.family}, {patient.blood || "Unavailable"}
                </span>
              </div>
              <div style={{ marginTop: 8 }}>
                <label
                  htmlFor="emergency-hospital-select"
                  style={{ display: "block", fontSize: 11, textTransform: "uppercase", letterSpacing: "0.08em", color: "#9CA3AF", marginBottom: 4 }}
                >
                  Emergency Care Location *
                </label>
                <select
                  id="emergency-hospital-select"
                  value={selectedLocId}
                  onChange={(e) => setSelectedLocId(e.target.value)}
                  style={{
                    width: "100%",
                    background: "#111827",
                    color: "#FAF9F7",
                    border: "1px solid #334155",
                    borderRadius: 6,
                    padding: "8px 10px",
                    fontSize: 12.5,
                  }}
                >
                  {EMERGENCY_LOCATIONS.map((loc) => (
                    <option key={loc.id} value={loc.id}>
                      {loc.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <button
                onClick={handleSend}
                disabled={loading}
                style={{
                  flex: 1,
                  background: "#C0152A",
                  color: "#fff",
                  border: "none",
                  padding: "13px 20px",
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 14,
                  fontWeight: 600,
                  cursor: loading ? "not-allowed" : "pointer",
                }}
              >
                {loading ? "Submitting Emergency Request..." : "CONFIRM — TRIGGER NOW"}
              </button>
              <button
                onClick={onClose}
                style={{
                  background: "transparent",
                  color: "#9CA3AF",
                  border: "1px solid #6B7280",
                  padding: "13px 20px",
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 13,
                  cursor: "pointer",
                }}
              >
                Cancel
              </button>
            </div>
          </>
        ) : (
          <div style={{ textAlign: "center", padding: "12px 0" }}>
            <div style={{ display: "flex", justifyContent: "center", marginBottom: 14, color: "#2CA8A0" }}>
              <CheckCircle2 size={44} />
            </div>
            <div
              style={{
                fontFamily: "'Cormorant Garamond', serif",
                fontSize: 26,
                fontWeight: 700,
                color: "#2CA8A0",
                marginBottom: 8,
              }}
            >
              Emergency Request Queued
            </div>
            <div
              style={{
                background: "#0A1628",
                border: "1px solid rgba(44,168,160,0.35)",
                borderRadius: 8,
                padding: "12px 16px",
                margin: "12px 0 16px",
                fontFamily: "'JetBrains Mono', monospace",
                fontSize: 12.5,
                color: "#FAF9F7",
                lineHeight: 1.7,
              }}
            >
              <div>Request ID: {result.requestId || "Recorded"}</div>
              <div>Status: {result.status || "PENDING_COORDINATOR_REVIEW"}</div>
            </div>
            <div
              style={{
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 13,
                color: "#CBD5E1",
                lineHeight: 1.7,
              }}
            >
              {result.notifiedCount && result.notifiedCount > 0
                ? `${result.notifiedCount} compatible donors notified.`
                : "Queued for coordinator review and donor approval. No donors have been notified automatically yet."}
            </div>
            <button
              onClick={onClose}
              style={{
                marginTop: 20,
                background: "#2CA8A0",
                color: "#07111E",
                border: "none",
                padding: "10px 28px",
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 13,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              Close
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// ── RELIABILITY BAR ───────────────────────────────────────────────────────────
function ReliabilityBar({ value }: { value: number }) {
  const [w, setW] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => setW(value), 400);
    return () => clearTimeout(t);
  }, [value]);
  return (
    <div style={{ background: "#1e293b", borderRadius: 4, height: 6, overflow: "hidden" }}>
      <div
        style={{
          height: "100%",
          width: `${w}%`,
          background: "#2CA8A0",
          borderRadius: 4,
          transition: "width 1.2s cubic-bezier(.34,1.56,.64,1)",
        }}
      />
    </div>
  );
}

// ── EMERGENCY STRIP ───────────────────────────────────────────────────────────
function EmergencyStrip({ patient, onTrigger }: { patient: typeof PATIENT; onTrigger: () => void }) {
  return (
    <div
      style={{
        background: "rgba(192,21,42,0.12)",
        border: "1px solid #C0152A",
        borderRadius: 10,
        padding: "20px 24px",
        marginTop: 8,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 12,
        }}
      >
        <div>
          <div
            style={{
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 11,
              color: "#C0152A",
              letterSpacing: "1.5px",
              textTransform: "uppercase",
              marginBottom: 4,
            }}
          >
            Emergency Protocol
          </div>
          <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#FAF9F7" }}>
            Is {patient.name || "the patient"}&apos;s hemoglobin critically low or do you have an urgent need?
          </div>
        </div>
        <button
          onClick={onTrigger}
          style={{
            background: "#C0152A",
            color: "#fff",
            border: "none",
            padding: "12px 20px",
            fontFamily: "'DM Sans', sans-serif",
            fontSize: 13,
            fontWeight: 700,
            cursor: "pointer",
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
            letterSpacing: "0.5px",
          }}
        >
          <AlertOctagon size={16} />
          <span>TRIGGER EMERGENCY REQUEST</span>
        </button>
      </div>
    </div>
  );
}

// ── PANEL 1 — HOME ────────────────────────────────────────────────────────────
function PanelHome({
  patient,
  patientProfile,
  history,
  hemoglobinHistory,
  countdown,
  nextTransfusion,
  nextTransfusionHospital,
  onEmergency,
  showRequestForm,
  onToggleRequestForm,
  requestSuccessBanner,
  onDismissRequestBanner,
  requestFormNode,
}: {
  patient: any;
  patientProfile: PatientProfilePrefill | null;
  history: HistoryRecord[];
  hemoglobinHistory: HemoglobinMeasurement[];
  countdown: CountdownTime;
  nextTransfusion: string;
  nextTransfusionHospital: string;
  onEmergency: () => void;
  showRequestForm: boolean;
  onToggleRequestForm: () => void;
  requestSuccessBanner: { requestId: string; status: string; message: string } | null;
  onDismissRequestBanner: () => void;
  requestFormNode: React.ReactNode;
}) {
  const stats: StatCard[] = [];

  const validHbEntries = hemoglobinHistory.filter(
    (m) => typeof m?.value === "number" && Number.isFinite(m.value)
  );
  const latestHbMeasurement =
    validHbEntries.length > 0 ? validHbEntries[validHbEntries.length - 1] : null;
  const validHistoryDates = history
    .map((r) => ({ record: r, ms: r?.date ? Date.parse(r.date) : Number.NaN }))
    .filter((item) => Number.isFinite(item.ms) && item.ms <= Date.now())
    .sort((a, b) => b.ms - a.ms);
  const latestHistoryWithHb = history
    .filter(
      (r) =>
        (typeof r.hemoglobinAfter === "number" && Number.isFinite(r.hemoglobinAfter)) ||
        (typeof r.hemoglobinBefore === "number" && Number.isFinite(r.hemoglobinBefore))
    )
    .pop();

  if (latestHbMeasurement && latestHbMeasurement.value !== null && Number.isFinite(latestHbMeasurement.value)) {
    const measuredDate =
      latestHbMeasurement.measurementDate && Number.isFinite(Date.parse(latestHbMeasurement.measurementDate))
        ? `Recorded ${new Date(latestHbMeasurement.measurementDate).toLocaleDateString()}`
        : latestHbMeasurement.verification === "verified"
        ? "Verified measurement"
        : "Self-reported measurement";
    stats.push({
      label: "Hemoglobin",
      value: latestHbMeasurement.value,
      unit: "g/dL",
      color: "#2CA8A0",
      note: measuredDate,
    });
  } else if (latestHistoryWithHb) {
    const hbValue =
      typeof latestHistoryWithHb.hemoglobinAfter === "number" &&
      Number.isFinite(latestHistoryWithHb.hemoglobinAfter)
        ? latestHistoryWithHb.hemoglobinAfter
        : latestHistoryWithHb.hemoglobinBefore;
    if (typeof hbValue === "number" && Number.isFinite(hbValue)) {
      stats.push({
        label: "Hemoglobin",
        value: hbValue,
        unit: "g/dL",
        color: "#2CA8A0",
        note:
          latestHistoryWithHb.date && Number.isFinite(Date.parse(latestHistoryWithHb.date))
            ? `Recorded ${new Date(latestHistoryWithHb.date).toLocaleDateString()}`
            : "From persisted transfusion record",
      });
    }
  }

  if (validHistoryDates.length > 0) {
    const daysSinceLast = Math.max(
      0,
      Math.floor((Date.now() - validHistoryDates[0].ms) / 86400000)
    );
    if (Number.isFinite(daysSinceLast)) {
      stats.push({
        label: "Days Since Last",
        value: daysSinceLast,
        unit: daysSinceLast === 1 ? "day" : "days",
        color: "#D4A847",
        note: `Last transfusion ${new Date(validHistoryDates[0].ms).toLocaleDateString()}`,
      });
    }
  }

  const rawProfile = patientProfile as Record<string, any> | null;
  const persistedWindowDays =
    typeof rawProfile?.windowOpensDays === "number" && Number.isFinite(rawProfile.windowOpensDays)
      ? rawProfile.windowOpensDays
      : null;
  const persistedWindowDate =
    typeof rawProfile?.windowOpensAt === "string" && Number.isFinite(Date.parse(rawProfile.windowOpensAt))
      ? rawProfile.windowOpensAt
      : typeof rawProfile?.nextWindowDate === "string" &&
        Number.isFinite(Date.parse(rawProfile.nextWindowDate))
      ? rawProfile.nextWindowDate
      : null;

  if (persistedWindowDays !== null) {
    stats.push({
      label: "Window Opens",
      value: persistedWindowDays,
      unit: persistedWindowDays === 1 ? "day" : "days",
      color: "#2CA8A0",
      note: "From persisted care schedule",
    });
  } else if (persistedWindowDate) {
    stats.push({
      label: "Window Opens",
      value: new Date(persistedWindowDate).toLocaleDateString(),
      unit: "",
      color: "#2CA8A0",
      note: "From persisted care schedule",
    });
  }

  const verifiedMeasurements = [
    ...validHbEntries.filter((m) => m.verification === "verified"),
    ...history.filter(
      (r) =>
        r.verified &&
        ((typeof r.hemoglobinAfter === "number" && Number.isFinite(r.hemoglobinAfter)) ||
          (typeof r.hemoglobinBefore === "number" && Number.isFinite(r.hemoglobinBefore)))
    ),
  ];

  const nextTransfusionMs = nextTransfusion ? Date.parse(nextTransfusion) : Number.NaN;
  const hasValidFutureTransfusion = Boolean(
    nextTransfusion &&
      Number.isFinite(nextTransfusionMs) &&
      nextTransfusionMs > Date.now() &&
      countdown.valid
  );
  const greetingName = [patient.name, patient.family].filter(Boolean).join(" ").trim() || "Patient";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-end",
          flexWrap: "wrap",
          gap: 16,
        }}
      >
        <div>
          <div
            style={{
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 11,
              color: "#C0152A",
              letterSpacing: "1.8px",
              textTransform: "uppercase",
              marginBottom: 8,
            }}
          >
            Family Dashboard
          </div>
          <div
            style={{
              fontFamily: "'Cormorant Garamond', serif",
              fontSize: 34,
              fontWeight: 700,
              color: "#FAF9F7",
              lineHeight: 1.2,
            }}
          >
            Welcome, {greetingName}.
            <br />
            <span style={{ color: "#9CA3AF", fontSize: 22, fontStyle: "italic" }}>
              Patient coordination overview{patient.blood ? ` · ${patient.blood}` : ""}
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={onToggleRequestForm}
          style={{
            background: showRequestForm ? "#1e293b" : "#2CA8A0",
            color: showRequestForm ? "#FAF9F7" : "#07111E",
            border: showRequestForm ? "1px solid #475569" : "none",
            borderRadius: 8,
            padding: "11px 18px",
            fontFamily: "'DM Sans', sans-serif",
            fontSize: 13.5,
            fontWeight: 700,
            cursor: "pointer",
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
          }}
        >
          {showRequestForm ? <X size={16} /> : <Plus size={16} />}
          <span>{showRequestForm ? "Close Request Form" : "Create Blood Request"}</span>
        </button>
      </div>

      {requestSuccessBanner && (
        <div
          role="status"
          style={{
            background: "rgba(26, 122, 74, 0.22)",
            border: "1px solid #2CA8A0",
            borderRadius: 10,
            padding: "14px 18px",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <div style={{ fontSize: 13.5, color: "#ECFDF5", lineHeight: 1.5 }}>
            <strong style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "#5EEAD4" }}>
              <CheckCircle2 size={16} />
              Blood Request Submitted
            </strong>
            <div style={{ marginTop: 4 }}>
              Request ID:{" "}
              <code style={{ fontFamily: "'JetBrains Mono', monospace", fontWeight: 700 }}>
                {requestSuccessBanner.requestId}
              </code>{" "}
              · Status:{" "}
              <code style={{ fontFamily: "'JetBrains Mono', monospace", fontWeight: 700 }}>
                {requestSuccessBanner.status}
              </code>
            </div>
            <div style={{ fontSize: 12.5, color: "#CBD5E1", marginTop: 2 }}>
              {requestSuccessBanner.message}
            </div>
          </div>
          <button
            type="button"
            onClick={onDismissRequestBanner}
            aria-label="Dismiss confirmation"
            style={{
              background: "transparent",
              border: "1px solid rgba(44, 168, 160, 0.45)",
              color: "#99F6E4",
              borderRadius: 6,
              padding: "6px 10px",
              fontSize: 12,
              cursor: "pointer",
            }}
          >
            Dismiss
          </button>
        </div>
      )}

      {showRequestForm && requestFormNode}

      {hasValidFutureTransfusion && (
        <div style={{ background: "#111827", borderTop: "2px solid #2CA8A0", borderRadius: "0 0 12px 12px", padding: 24 }}>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 14,
              alignItems: "flex-start",
            }}
          >
            <div>
              <div
                style={{
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 11,
                  color: "#2CA8A0",
                  letterSpacing: "1.5px",
                  textTransform: "uppercase",
                  marginBottom: 8,
                }}
              >
                Next Transfusion
              </div>
              <div style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 24, fontWeight: 700, color: "#FAF9F7" }}>
                {new Date(nextTransfusion).toLocaleString()}
              </div>
              {(nextTransfusionHospital || patient.hospital || patient.city) && (
                <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "#9CA3AF", marginTop: 4 }}>
                  {[nextTransfusionHospital || patient.hospital, patient.city].filter(Boolean).join(" · ")}
                </div>
              )}
            </div>
            <div>
              <div
                style={{
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 10,
                  color: "#6B7280",
                  letterSpacing: "1.2px",
                  textTransform: "uppercase",
                  marginBottom: 6,
                  textAlign: "right",
                }}
              >
                Countdown
              </div>
              <div
                style={{
                  fontFamily: "'JetBrains Mono', monospace",
                  fontSize: 18,
                  color: "#D4A847",
                  letterSpacing: 1.5,
                  textAlign: "right",
                }}
              >
                {`${pad(countdown.d)}d ${pad(countdown.h)}h ${pad(countdown.m)}m ${pad(countdown.s)}s`}
              </div>
            </div>
          </div>
        </div>
      )}

      {stats.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 14 }}>
          {stats.map((s) => (
            <div
              key={s.label}
              style={{
                background: "#111827",
                border: "1px solid #1e293b",
                borderRadius: 12,
                padding: "18px 20px",
                borderLeft: `3px solid ${s.color}`,
                minWidth: 0,
              }}
            >
              <div
                style={{
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 11,
                  color: "#9CA3AF",
                  letterSpacing: "1.3px",
                  textTransform: "uppercase",
                  marginBottom: 8,
                }}
              >
                {s.label}
              </div>
              <div
                style={{
                  fontFamily: "'JetBrains Mono', monospace",
                  fontSize: "clamp(1.1rem, 2vw, 1.45rem)",
                  fontWeight: 600,
                  color: s.color,
                  overflowWrap: "break-word",
                  lineHeight: 1.3,
                }}
              >
                {s.value}
                {s.unit ? (
                  <span style={{ fontSize: 13, color: "#9CA3AF", marginLeft: 4 }}>{s.unit}</span>
                ) : null}
              </div>
              <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#9CA3AF", marginTop: 6 }}>
                {s.note}
              </div>
            </div>
          ))}
        </div>
      )}

      {verifiedMeasurements.length > 0 && (
        <div style={{ background: "#111827", borderLeft: "2px solid #2CA8A0", borderRadius: "0 12px 12px 0", padding: "16px 20px" }}>
          <div
            style={{
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 10,
              color: "#2CA8A0",
              letterSpacing: "1.3px",
              textTransform: "uppercase",
              marginBottom: 6,
            }}
          >
            Clinical Trend Summary
          </div>
          <div style={{ fontFamily: "'DM Sans', sans-serif", color: "#CBD5E1", fontSize: 13.5 }}>
            Showing {verifiedMeasurements.length} verified clinical measurement{verifiedMeasurements.length === 1 ? "" : "s"} from persisted patient records.
          </div>
        </div>
      )}

      <EmergencyStrip patient={patient} onTrigger={onEmergency} />
    </div>
  );
}

// ── PANEL 2 — CALENDAR ────────────────────────────────────────────────────────
interface SelectedDay extends CalendarEvent {
  day: number;
}

function PanelCalendar({ patient }: { patient: typeof PATIENT }) {
  const [selectedDay, setSelectedDay] = useState<SelectedDay | null>(null);
  const today = new Date();
  const year = today.getFullYear(),
    month = today.getMonth();
  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const monthLabel = today.toLocaleDateString("en-US", { month: "long", year: "numeric" });

  const getEvent = (_day: number): CalendarEvent | null => null;

  const eventStyles: Record<CalendarEvent["type"], { bg: string; color: string }> = {
    confirmed: { bg: "#2CA8A0", color: "#fff" },
    outreach: { bg: "#D4A847", color: "#0D0D0D" },
    unconfirmed: { bg: "#C0152A", color: "#fff" },
    past: { bg: "#8B1A2A", color: "#FAF9F7" },
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <div>
        <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#C0152A", letterSpacing: "1.8px", textTransform: "uppercase", marginBottom: 8 }}>
          {patient.name || "Patient"}&apos;s Schedule
        </div>
        <div style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 32, fontWeight: 700, color: "#FAF9F7" }}>
          Transfusion Calendar
        </div>
      </div>

      <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
        {([
          ["#2CA8A0", "Confirmed"],
          ["#D4A847", "Outreach"],
          ["#C0152A", "Unconfirmed"],
          ["#8B1A2A", "Past"],
        ] as [string, string][]).map(([color, label]) => (
          <div key={label} style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <div style={{ width: 10, height: 10, borderRadius: "50%", background: color }} />
            <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#9CA3AF" }}>{label}</span>
          </div>
        ))}
      </div>

      <div style={{ background: "#111827", borderRadius: 12, padding: 20 }}>
        <div style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 20, fontWeight: 600, color: "#FAF9F7", marginBottom: 16, textAlign: "center" }}>
          {monthLabel}
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(7,1fr)", gap: 4, marginBottom: 8 }}>
          {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
            <div key={d} style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#6B7280", textAlign: "center", paddingBottom: 8 }}>
              {d}
            </div>
          ))}
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(7,1fr)", gap: 4 }}>
          {Array.from({ length: firstDay }).map((_, i) => (
            <div key={`e-${i}`} />
          ))}
          {Array.from({ length: daysInMonth }, (_, i) => i + 1).map((day) => {
            const ev = getEvent(day);
            const isToday = day === today.getDate() && today.getMonth() === month && today.getFullYear() === year;
            const st = ev ? eventStyles[ev.type] : { bg: "transparent", color: "#9CA3AF" };
            return (
              <div
                key={day}
                onClick={() => setSelectedDay(ev ? { day, ...ev } : null)}
                style={{
                  background: st.bg,
                  color: st.color,
                  borderRadius: 6,
                  padding: "8px 4px",
                  textAlign: "center",
                  cursor: ev ? "pointer" : "default",
                  fontFamily: "'JetBrains Mono', monospace",
                  fontSize: 13,
                  border: isToday ? "1px solid #FAF9F7" : "1px solid transparent",
                }}
              >
                {day}
              </div>
            );
          })}
        </div>
      </div>

      {selectedDay && (
        <div style={{ background: "#111827", border: "1px solid #C0152A", borderRadius: 10, padding: 20 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div>
              <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#C0152A", letterSpacing: "1.3px", textTransform: "uppercase", marginBottom: 4 }}>
                Day {selectedDay.day}
              </div>
              <div style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 20, fontWeight: 700, color: "#FAF9F7" }}>
                {selectedDay.label}
              </div>
            </div>
            <button
              onClick={() => setSelectedDay(null)}
              aria-label="Close day details"
              style={{ background: "transparent", border: "none", color: "#9CA3AF", cursor: "pointer" }}
            >
              <X size={18} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ── PANEL 3 — DONOR CIRCLE ────────────────────────────────────────────────────
function PanelDonors({
  donors,
  onOpenChat,
}: {
  donors: Donor[];
  onOpenChat: () => void;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <div>
        <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#C0152A", letterSpacing: "1.8px", textTransform: "uppercase", marginBottom: 8 }}>
          Your Network
        </div>
        <div style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 32, fontWeight: 700, color: "#FAF9F7" }}>
          Eligible Donors
        </div>
        <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#9CA3AF", marginTop: 4 }}>
          Compatibility-matched blood donors in your city (pending coordinator verification).
        </div>
      </div>

      {donors.length === 0 ? (
        <div style={{ background: "#111827", border: "1px solid #1e293b", borderRadius: 12, padding: 20, fontSize: 13.5, color: "#9CA3AF" }}>
          Automated patient donor-circle listing is awaiting coordinator-verified antibody records and location confirmation.
        </div>
      ) : (
        donors.map((d) => (
          <div
            key={d.id}
            style={{
              background: "#111827",
              border: `1px solid ${d.eligible === false ? "rgba(192,21,42,0.3)" : d.primary ? "#2CA8A0" : "#D4A847"}`,
              borderRadius: 12,
              padding: 24,
              opacity: d.eligible === false ? 0.75 : 1,
            }}
          >
            <div style={{ display: "flex", gap: 16, alignItems: "flex-start", flexWrap: "wrap" }}>
              <div
                style={{
                  width: 50,
                  height: 50,
                  borderRadius: "50%",
                  background: d.eligible === false ? "#1e293b" : d.primary ? "#8B1A2A" : "#1e293b",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontFamily: "'JetBrains Mono', monospace",
                  fontSize: 13,
                  color: "#FAF9F7",
                  flexShrink: 0,
                }}
              >
                {d.initials}
              </div>
              <div style={{ flex: 1 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 4 }}>
                  <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 16, fontWeight: 600, color: "#FAF9F7" }}>
                    {d.name}
                  </div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <span
                      style={{
                        padding: "2px 10px",
                        fontFamily: "'DM Sans', sans-serif",
                        fontSize: 10,
                        fontWeight: 600,
                        letterSpacing: "0.8px",
                        background: d.eligible === false ? "rgba(107,114,128,0.15)" : d.primary ? "rgba(44,168,160,0.15)" : "rgba(212,168,71,0.15)",
                        color: d.eligible === false ? "#6B7280" : d.primary ? "#2CA8A0" : "#D4A847",
                        border: `1px solid ${d.eligible === false ? "#6B7280" : d.primary ? "#2CA8A0" : "#D4A847"}`,
                      }}
                    >
                      {d.eligible === false ? "DEFERRED" : "CANDIDATE"}
                    </span>
                  </div>
                </div>
                <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#9CA3AF" }}>
                  {d.blood} · {d.city} · {d.donations ?? "—"} donations total
                </div>

                {d.matchScore !== undefined && d.scoreBreakdown && (
                  <div
                    style={{
                      background: "#0A1628",
                      borderRadius: 8,
                      padding: "12px 16px",
                      marginTop: 14,
                      borderLeft: `3px solid ${d.eligible === false ? "#C0152A" : "#2CA8A0"}`,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                      <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 10, color: "#6B7280", letterSpacing: "0.8px", textTransform: "uppercase", fontWeight: 600 }}>
                        Score Breakdown
                      </span>
                      <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12, color: d.eligible === false ? "#C0152A" : "#2CA8A0", fontWeight: "bold" }}>
                        Match Score: {d.matchScore}/100
                      </span>
                    </div>
                    <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#9CA3AF", lineHeight: 1.5 }}>
                      {d.scoreBreakdown.explanation}
                    </div>
                  </div>
                )}

                {d.matchScore === undefined && (
                  <div style={{ marginTop: 12 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 5 }}>
                      <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#6B7280" }}>Reliability</span>
                      <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: "#9CA3AF" }}>
                        {d.reliability == null ? "No verified reliability score" : `${d.reliability}%`}
                      </span>
                    </div>
                    {d.reliability != null && <ReliabilityBar value={d.reliability} />}
                  </div>
                )}
              </div>
              <div style={{ textAlign: "right" }}>
                <span
                  style={{
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 12,
                    fontWeight: 600,
                    color: d.eligible === false ? "#6B7280" : d.status === "Confirmed" ? "#2CA8A0" : "#9CA3AF",
                  }}
                >
                  {d.eligible === false ? "Deferred" : d.status}
                </span>
              </div>
            </div>
          </div>
        ))
      )}

      <div style={{ display: "flex", gap: 12 }}>
        <button
          onClick={onOpenChat}
          style={{
            background: "transparent",
            color: "#2CA8A0",
            border: "1px solid #2CA8A0",
            padding: "10px 22px",
            fontFamily: "'DM Sans', sans-serif",
            fontSize: 13,
            fontWeight: 500,
            cursor: "pointer",
          }}
        >
          Message Coordinator
        </button>
      </div>
      <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, fontWeight: 300, color: "#6B7280", fontStyle: "italic", lineHeight: 1.7 }}>
        Donor identities are protected under Raksha AI&apos;s privacy protocol. Contact is mediated through the care coordinator only.
      </div>
    </div>
  );
}

// ── PANEL 4 — HISTORY ─────────────────────────────────────────────────────────
function PanelHistory({
  history,
  hemoglobinHistory,
  historyState,
}: {
  history: HistoryRecord[];
  hemoglobinHistory: HemoglobinMeasurement[];
  historyState: "loading" | "empty" | "records" | "unavailable";
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <div>
        <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#C0152A", letterSpacing: "1.8px", textTransform: "uppercase", marginBottom: 8 }}>
          Medical Records
        </div>
        <div style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 32, fontWeight: 700, color: "#FAF9F7" }}>
          Transfusion History
        </div>
      </div>
      {historyState === "unavailable" && (
        <p role="alert" style={{ color: "#FCA5A5" }}>
          History is unavailable right now. Please retry later.
        </p>
      )}
      {historyState === "loading" && <p style={{ color: "#9CA3AF" }}>Loading persisted history...</p>}
      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: "'DM Sans', sans-serif", fontSize: 13 }}>
          <thead>
            <tr style={{ borderBottom: "1px solid #1e293b" }}>
              {["Date", "Units", "Hb Before", "Hb After", "Donor", "Reaction", "Centre"].map((h) => (
                <th
                  key={h}
                  style={{
                    padding: "10px 14px",
                    textAlign: "left",
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 10,
                    color: "#6B7280",
                    letterSpacing: "1.3px",
                    textTransform: "uppercase",
                    whiteSpace: "nowrap",
                  }}
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {history.length === 0 && historyState === "empty" && (
              <tr>
                <td colSpan={7} style={{ padding: 24, color: "#9CA3AF", textAlign: "center" }}>
                  No persisted transfusion records are available.
                </td>
              </tr>
            )}
            {history.map((r, i) => (
              <tr key={r.id} style={{ background: i % 2 === 0 ? "#111827" : "#0F1A2E" }}>
                <td style={{ padding: "12px 14px", color: "#FAF9F7", fontFamily: "'JetBrains Mono', monospace", fontSize: 12, whiteSpace: "nowrap" }}>
                  {r.date && Number.isFinite(Date.parse(r.date)) ? new Date(r.date).toLocaleDateString() : "Not recorded"}
                </td>
                <td style={{ padding: "12px 14px", color: "#9CA3AF", textAlign: "center" }}>{r.units ?? "Not recorded"}</td>
                <td style={{ padding: "12px 14px", color: "#C0152A", fontFamily: "'JetBrains Mono', monospace", fontWeight: 500 }}>
                  {r.hemoglobinBefore ?? "Not recorded"}
                </td>
                <td style={{ padding: "12px 14px", color: "#2CA8A0", fontFamily: "'JetBrains Mono', monospace", fontWeight: 500 }}>
                  {r.hemoglobinAfter ?? "Not recorded"}
                </td>
                <td style={{ padding: "12px 14px", color: "#9CA3AF" }}>{r.donorId || "Not recorded"}</td>
                <td style={{ padding: "12px 14px" }}>
                  {r.reaction === true ? (
                    <span style={{ color: "#C0152A", fontSize: 11 }}>Reaction reported</span>
                  ) : r.reaction === false ? (
                    <span style={{ color: "#9CA3AF", fontSize: 11 }}>No reaction reported</span>
                  ) : (
                    <span style={{ color: "#9CA3AF", fontSize: 11 }}>Not recorded</span>
                  )}
                </td>
                <td style={{ padding: "12px 14px", color: "#6B7280", fontSize: 12 }}>{r.center || "Not recorded"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <section aria-label="Hemoglobin measurements" style={{ background: "#111827", border: "1px solid #1e293b", padding: 16 }}>
        <h3 style={{ color: "#FAF9F7", marginBottom: 8 }}>Hemoglobin measurements</h3>
        {historyState === "empty" && (
          <p style={{ color: "#9CA3AF" }}>No persisted hemoglobin measurements are available.</p>
        )}
        {hemoglobinHistory.map((measurement) => (
          <p key={measurement.id} style={{ color: "#9CA3AF", marginTop: 6 }}>
            {measurement.value ?? "Value not recorded"} {measurement.value === null ? "" : "g/dL"} ·{" "}
            {measurement.measurementDate && Number.isFinite(Date.parse(measurement.measurementDate))
              ? new Date(measurement.measurementDate).toLocaleDateString()
              : "Measurement date not recorded"}{" "}
            ·{" "}
            {measurement.source === "patient_self_reported"
              ? "Patient-reported; not clinically verified"
              : "Legacy source unknown; unverified"}
          </p>
        ))}
      </section>
      <div>
        <button
          onClick={() => window.print()}
          style={{
            background: "transparent",
            color: "#C0152A",
            border: "1px solid #C0152A",
            padding: "10px 24px",
            fontFamily: "'DM Sans', sans-serif",
            fontSize: 13,
            fontWeight: 500,
            cursor: "pointer",
          }}
        >
          Export for Doctor
        </button>
      </div>
    </div>
  );
}

// ── PANEL 5 — HEALTH TRACKER ──────────────────────────────────────────────────
interface TooltipProps {
  active?: boolean;
  payload?: Array<{ value: number }>;
  label?: string;
}

function CustomTooltip({ active, payload, label }: TooltipProps) {
  if (!active || !payload?.length) return null;
  const v = payload[0]?.value;
  return (
    <div style={{ background: "#111827", border: "1px solid #1e293b", borderRadius: 8, padding: "10px 14px" }}>
      <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12, color: "#6B7280", marginBottom: 4 }}>{label}</div>
      <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 16, color: "#9CA3AF" }}>
        {v ?? "Unavailable"}
        {v !== null ? " g/dL" : ""}
      </div>
    </div>
  );
}

interface DotProps {
  cx?: number;
  cy?: number;
  payload?: HealthPoint;
}

function CustomDot({ cx, cy, payload }: DotProps) {
  if (!payload || payload.hb === null || cx === undefined || cy === undefined) return null;
  return <circle cx={cx} cy={cy} r={4} fill="#2CA8A0" stroke="#0D0D0D" strokeWidth={2} />;
}

function PanelTracker({
  healthData,
  transfusionCount,
  historyState,
}: {
  healthData: HealthPoint[];
  transfusionCount: number;
  historyState: "loading" | "empty" | "records" | "unavailable";
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <div>
        <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#C0152A", letterSpacing: "1.8px", textTransform: "uppercase", marginBottom: 8 }}>
          Recorded Measurements
        </div>
        <div style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 32, fontWeight: 700, color: "#FAF9F7" }}>
          Health Tracker
        </div>
        <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#6B7280", marginTop: 4 }}>
          Only persisted measurements are shown. No clinical interpretation is provided.
        </div>
      </div>
      {historyState === "unavailable" && (
        <p role="alert" style={{ color: "#FCA5A5" }}>
          Clinical history is unavailable right now.
        </p>
      )}
      {historyState === "loading" && <p style={{ color: "#9CA3AF" }}>Loading persisted clinical history...</p>}
      {historyState === "empty" && <p style={{ color: "#9CA3AF" }}>No persisted clinical measurements are recorded.</p>}
      {healthData.length > 0 && (
        <div style={{ background: "#111827", borderRadius: 12, padding: "24px 16px 16px" }}>
          <ResponsiveContainer width="100%" height={280}>
            <AreaChart data={healthData} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
              <CartesianGrid stroke="rgba(255,255,255,0.05)" vertical={false} />
              <XAxis dataKey="month" tick={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 10, fill: "#6B7280" }} axisLine={false} tickLine={false} />
              <YAxis domain={["auto", "auto"]} tick={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 10, fill: "#6B7280" }} axisLine={false} tickLine={false} />
              <Tooltip content={<CustomTooltip />} />
              <Area type="monotone" dataKey="hb" stroke="#2CA8A0" strokeWidth={2.5} fill="rgba(44,168,160,0.12)" dot={<CustomDot />} connectNulls={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 12 }}>
        {[
          { label: "Persisted transfusions", value: String(transfusionCount) },
          { label: "Recorded Hb measurements", value: String(healthData.length) },
        ].map((stat) => (
          <div key={stat.label} style={{ background: "#111827", border: "1px solid #1e293b", borderRadius: 10, padding: "14px 16px" }}>
            <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 22, color: "#FAF9F7" }}>{stat.value}</div>
            <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#6B7280", marginTop: 5 }}>{stat.label}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function PanelPassport({
  patient,
  history,
  historyState,
}: {
  patient: typeof PATIENT;
  history: HistoryRecord[];
  historyState: "loading" | "empty" | "records" | "unavailable";
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div>
        <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#2CA8A0", letterSpacing: "1.8px", textTransform: "uppercase", marginBottom: 8 }}>
          Patient Records
        </div>
        <div style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 32, fontWeight: 700, color: "#FAF9F7" }}>
          Transfusion History
        </div>
        <p style={{ color: "#9CA3AF", marginTop: 8 }}>
          This view shows records stored in RakshAI. Hospital verification and clinical validation are not integrated.
        </p>
      </div>
      <div style={{ background: "#111827", border: "1px solid #1e293b", borderRadius: 12, padding: 20 }}>
        <div style={{ color: "#6B7280", fontSize: 11, textTransform: "uppercase", marginBottom: 8 }}>Registration profile</div>
        <div style={{ color: "#FAF9F7" }}>Blood group: {patient.blood || "Not recorded"}</div>
        <div style={{ color: "#9CA3AF", fontSize: 12, marginTop: 4 }}>Profile value; not independently verified.</div>
      </div>
      {historyState === "loading" && <p style={{ color: "#9CA3AF" }}>Loading persisted history...</p>}
      {historyState === "unavailable" && (
        <p role="alert" style={{ color: "#FCA5A5" }}>
          History is unavailable. No passport or transfer verification can be provided.
        </p>
      )}
      {historyState === "empty" && <p style={{ color: "#9CA3AF" }}>No persisted transfusion records are available.</p>}
      {history.map((record) => (
        <article key={record.id} style={{ background: "#111827", border: "1px solid #1e293b", borderRadius: 10, padding: 16 }}>
          <h3 style={{ color: "#FAF9F7" }}>
            Transfusion · {record.date && Number.isFinite(Date.parse(record.date)) ? new Date(record.date).toLocaleDateString() : "Date not recorded"}
          </h3>
          <p style={{ color: "#9CA3AF", marginTop: 6 }}>
            Units: {record.units ?? "Not recorded"}; reaction:{" "}
            {record.reaction === true ? "reported" : record.reaction === false ? "none reported" : "not recorded"}.
          </p>
          <p style={{ color: "#9CA3AF", marginTop: 4 }}>
            Source: {record.source}; {record.verified ? "verified" : "not clinically verified"}.
          </p>
        </article>
      ))}
    </div>
  );
}

export default function PatientDashboard() {
  const { lang: language, setLang: setLanguage } = useLanguage();
  const [active, setActive] = useState<string>("home");
  const [showEmergency, setShowEmergency] = useState(false);
  const [showRequestForm, setShowRequestForm] = useState(false);
  const [requestSuccessBanner, setRequestSuccessBanner] = useState<{
    requestId: string;
    status: string;
    message: string;
  } | null>(null);
  const [patientProfile, setPatientProfile] = useState<PatientProfilePrefill | null>(null);
  const [isDemoUser, setIsDemoUser] = useState(false);
  const [patient, setPatient] = useState({
    id: "",
    name: "Loading...",
    age: null as number | null,
    blood: "",
    family: "",
    hospital: "",
    city: "",
    coordinator: "",
    gender: "",
  });
  const [donors, setDonors] = useState<Donor[]>([]);
  const [history, setHistory] = useState<HistoryRecord[]>([]);
  const [hemoglobinHistory, setHemoglobinHistory] = useState<HemoglobinMeasurement[]>([]);
  const [historyState, setHistoryState] = useState<"loading" | "empty" | "records" | "unavailable">("loading");
  const [toast, setToast] = useState<{ message: string; type: "success" | "error" | "info" } | null>(null);
  const [userEmail, setUserEmail] = useState("");
  const [emailVerified, setEmailVerified] = useState<boolean | null>(null);
  const [timelineRequests, setTimelineRequests] = useState<PatientTimelineRequest[]>([]);
  const [timelineState, setTimelineState] = useState<"loading" | "ready" | "empty" | "error">("loading");
  const [timelineError, setTimelineError] = useState<string | undefined>(undefined);
  const [nextTransfusion, setNextTransfusion] = useState("");
  const [nextTransfusionHospital, setNextTransfusionHospital] = useState("");
  const countdown = useCountdown(nextTransfusion);

  const showToast = useCallback((message: string, type: "success" | "error" | "info" = "success") => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 4000);
  }, []);

  const refreshVerificationStatus = async () => {
    try {
      const res = await fetch("/api/auth/me", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (data?.success && data?.user) {
        if (typeof data.user.email === "string") setUserEmail(data.user.email);
        if (typeof data.user.emailVerified === "boolean") {
          setEmailVerified(data.user.emailVerified);
        }
      }
    } catch {
      // Non-fatal: keep current state if refresh fails transiently
    }
  };

  const loadPatientTimeline = useCallback(async (patientId: string, signal?: AbortSignal) => {
    if (!patientId) return;
    try {
      const timelineRes = await fetch(`/api/patient/${encodeURIComponent(patientId)}/timeline`, {
        cache: "no-store",
        credentials: "same-origin",
        ...(signal ? { signal } : {}),
      });
      if (timelineRes.ok) {
        const timelineData = await timelineRes.json();
        if (timelineData?.success && Array.isArray(timelineData.requests)) {
          setTimelineRequests(timelineData.requests);
          setTimelineState(timelineData.requests.length > 0 ? "ready" : "empty");
          return;
        }
      }
      setTimelineState("error");
      setTimelineError("Unable to load request timeline.");
    } catch (timelineErr: any) {
      if (timelineErr?.name === "AbortError" || signal?.aborted) return;
      setTimelineState("error");
      setTimelineError("Unable to load request timeline.");
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    async function loadData() {
      setPatient({ id: "", name: "", age: null, blood: "", family: "", hospital: "", city: "", coordinator: "", gender: "" });
      setPatientProfile(null);
      setDonors([]);
      setHistory([]);
      setHemoglobinHistory([]);
      setHistoryState("loading");
      setTimelineRequests([]);
      setTimelineState("loading");
      setTimelineError(undefined);
      setNextTransfusion("");
      setNextTransfusionHospital("");
      try {
        let loggedInEmail = null;
        let loggedInUser: any = null;

        const meRes = await fetch("/api/auth/me", { cache: "no-store", signal: controller.signal });
        if (meRes.ok) {
          const meData = await meRes.json();
          if (meData.success && meData.user) {
            loggedInUser = meData.user;
            loggedInEmail = meData.user.email?.toLowerCase();
          }
        }

        if (!loggedInEmail || loggedInUser?.role !== "patient") {
          window.location.replace("/signin");
          return;
        }

        setIsDemoUser(Boolean(loggedInUser.isDemo));
        setUserEmail(loggedInUser.email || loggedInEmail);
        setEmailVerified(typeof loggedInUser.emailVerified === "boolean" ? loggedInUser.emailVerified : null);

        let foundPatient: any = null;
        if (loggedInEmail) {
          const res = await fetch(`/api/patient/by-email/${encodeURIComponent(loggedInEmail)}`, {
            cache: "no-store",
            signal: controller.signal,
          });
          if (res.ok) {
            const data = await res.json();
            if (data.success) {
              foundPatient = data.patient;
            }
          }
        }

        if (!foundPatient?.patientId || foundPatient.patientId !== loggedInUser.userId) {
          window.location.replace("/signin");
          return;
        }

        const patientId = foundPatient.patientId;
        const activeCity = foundPatient.city || foundPatient.address?.split(",")?.pop()?.trim() || "";
        const parsedDobMs = foundPatient.dob ? Date.parse(foundPatient.dob) : Number.NaN;
        const computedAge =
          Number.isFinite(parsedDobMs)
            ? Math.max(0, new Date().getFullYear() - new Date(parsedDobMs).getFullYear())
            : typeof foundPatient.age === "number" && Number.isFinite(foundPatient.age)
            ? foundPatient.age
            : null;

        setPatientProfile(foundPatient);
        setPatient({
          id: patientId,
          name: foundPatient.firstName || loggedInUser.name || "Patient",
          age: computedAge,
          blood: foundPatient.bloodGroup || "",
          family: foundPatient.lastName || "",
          hospital: foundPatient.hospital || "",
          city: activeCity,
          coordinator: foundPatient.hematologist || "",
          gender: foundPatient.gender || "",
        });

        try {
          const aptRes = await fetch(`/api/appointments?patientId=${encodeURIComponent(patientId)}`, {
            cache: "no-store",
            signal: controller.signal,
          });
          if (aptRes.ok) {
            const apts = await aptRes.json();
            if (Array.isArray(apts) && apts.length > 0) {
              const nowMs = Date.now();
              const validFutureApts = apts
                .filter((a: any) => {
                  const ms = a?.scheduledAt ? Date.parse(a.scheduledAt) : Number.NaN;
                  return Number.isFinite(ms) && ms > nowMs;
                })
                .sort((a: any, b: any) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt));
              if (validFutureApts[0]) {
                setNextTransfusion(validFutureApts[0].scheduledAt);
                setNextTransfusionHospital(validFutureApts[0].hospitalName || "");
              }
            }
          }
        } catch (aptErr) {
          console.error("Failed to load appointments for patient:", aptErr);
        }

        try {
          const matchRes = await fetch(`/api/patient/${encodeURIComponent(patientId)}/matches`, {
            cache: "no-store",
            signal: controller.signal,
          });
          if (matchRes.ok) {
            const matchData = await matchRes.json();
            if (Array.isArray(matchData) && matchData.length > 0) {
              setDonors(matchData);
            }
          }
        } catch (matchErr) {
          console.error("Match endpoint call failed:", matchErr);
        }

        try {
          const historyRes = await fetch(`/api/patient/${encodeURIComponent(patientId)}/history`, {
            cache: "no-store",
            signal: controller.signal,
          });
          if (historyRes.ok) {
            const historyData = await historyRes.json();
            if (!historyData.success || !Array.isArray(historyData.records) || !Array.isArray(historyData.hemoglobinHistory)) {
              setHistoryState("unavailable");
            } else {
              setHistory(historyData.records);
              setHemoglobinHistory(historyData.hemoglobinHistory);
              setHistoryState(historyData.records.length || historyData.hemoglobinHistory.length ? "records" : "empty");
            }
          } else {
            setHistoryState("unavailable");
          }
        } catch (historyErr: any) {
          if (historyErr?.name === "AbortError" || controller.signal.aborted) return;
          setHistoryState("unavailable");
          console.error("Failed to load transfusion history:", historyErr);
        }

        await loadPatientTimeline(patientId, controller.signal);
      } catch (err: any) {
        if (err?.name === "AbortError" || controller.signal.aborted) return;
        console.error("Failed to load patient live dashboard data:", err);
      }
    }
    void loadData();
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener("pageshow", onPageShow);
    return () => {
      controller.abort();
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [loadPatientTimeline]);

  const handleRequestCreated = async (createdRequest: any) => {
    setShowRequestForm(false);
    const reqId = createdRequest?.requestId || "Created";
    const status = createdRequest?.status || "CREATED";
    const bg = createdRequest?.input?.bloodGroup || "";
    const hospital = createdRequest?.input?.hospital || "";
    const msg = `Submitted to coordinator queue (${bg}${hospital ? ` · ${hospital}` : ""}).`;
    setRequestSuccessBanner({ requestId: reqId, status, message: msg });
    showToast(`Blood request ${reqId} submitted (${status}).`, "success");
    if (patient.id) {
      await loadPatientTimeline(patient.id);
    }
  };

  const handleEmergencySubmitted = async (resInfo: { requestId?: string; status?: string }) => {
    if (resInfo?.requestId) {
      setRequestSuccessBanner({
        requestId: resInfo.requestId,
        status: resInfo.status || "PENDING_COORDINATOR_REVIEW",
        message: "Emergency coordination request submitted to coordinator queue (no automated donor outreach dispatched).",
      });
    }
    if (patient.id) {
      await loadPatientTimeline(patient.id);
    }
  };

  const triggerEmergency = () => setShowEmergency(true);

  const dynamicHealthData: HealthPoint[] = [
    ...hemoglobinHistory.map((measurement) => ({
      month:
        measurement.measurementDate && Number.isFinite(Date.parse(measurement.measurementDate))
          ? new Date(measurement.measurementDate).toLocaleDateString()
          : "Measurement date not recorded",
      hb: measurement.value,
    })),
    ...history.flatMap((record) => [
      ...(record.hemoglobinBefore === null
        ? []
        : [
            {
              month: record.date ? `${new Date(record.date).toLocaleDateString()} (before)` : "Transfusion date not recorded (before)",
              hb: record.hemoglobinBefore,
            },
          ]),
      ...(record.hemoglobinAfter === null
        ? []
        : [
            {
              month: record.date ? `${new Date(record.date).toLocaleDateString()} (after)` : "Transfusion date not recorded (after)",
              hb: record.hemoglobinAfter,
            },
          ]),
    ]),
  ];

  const fullDisplayName = [patient.name, patient.family].filter(Boolean).join(" ").trim() || "Patient";
  const sidebarMeta = [
    `Patient: ${patient.name || "Loading..."}`,
    patient.blood || null,
    patient.age != null && Number.isFinite(patient.age) ? `Age ${patient.age}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const requestFormNode = patient.id ? (
    <PatientBloodRequestForm
      patientId={patient.id}
      patientName={fullDisplayName}
      profile={patientProfile}
      isDemo={isDemoUser}
      onCancel={() => setShowRequestForm(false)}
      onSuccess={handleRequestCreated}
    />
  ) : null;

  const PANELS: Record<string, React.ReactNode> = {
    home: (
      <PanelHome
        patient={patient}
        patientProfile={patientProfile}
        history={history}
        hemoglobinHistory={hemoglobinHistory}
        countdown={countdown}
        nextTransfusion={nextTransfusion}
        nextTransfusionHospital={nextTransfusionHospital}
        onEmergency={triggerEmergency}
        showRequestForm={showRequestForm}
        onToggleRequestForm={() => {
          setRequestSuccessBanner(null);
          setShowRequestForm((prev) => !prev);
        }}
        requestSuccessBanner={requestSuccessBanner}
        onDismissRequestBanner={() => setRequestSuccessBanner(null)}
        requestFormNode={requestFormNode}
      />
    ),
    calendar: <PanelCalendar patient={patient} />,
    donors: (
      <PanelDonors
        donors={donors}
        onOpenChat={() => window.dispatchEvent(new Event("open-raksha-chat"))}
      />
    ),
    history: <PanelHistory history={history} hemoglobinHistory={hemoglobinHistory} historyState={historyState} />,
    tracker: <PanelTracker healthData={dynamicHealthData} transfusionCount={history.length} historyState={historyState} />,
    passport: <PanelPassport patient={patient} history={history} historyState={historyState} />,
  };

  return (
    <div
      style={{
        display: "flex",
        minHeight: "100vh",
        fontFamily: "'DM Sans', sans-serif",
        background: "#0D0D0D",
        color: "#FAF9F7",
      }}
    >
      <style>{`
        @import url('${FONT_URL}');
        *{box-sizing:border-box;margin:0;padding:0;}
        html,body{color-scheme:dark;scrollbar-color:#1E3A4C #07111E;scrollbar-width:thin;}
        ::-webkit-scrollbar{width:8px;height:8px;}
        ::-webkit-scrollbar-track{background:#07111E;}
        ::-webkit-scrollbar-thumb{background:#1E3A4C;border-radius:4px;border:1px solid #0A1628;}
        ::-webkit-scrollbar-thumb:hover{background:#2CA8A0;}
        @keyframes pulse-border{0%,100%{box-shadow:0 0 0 1.5px #C0152A;}50%{box-shadow:0 0 0 3px #C0152A,0 0 12px rgba(192,21,42,0.4);}}
        @media(max-width:768px){.sidebar{display:none!important;}.mobile-tabs{display:flex!important;}.main-scroll{padding-bottom:80px!important;}.raksha-chat-widget{bottom:80px!important;right:16px!important;}}
      `}</style>

      {showEmergency && (
        <EmergencyModal
          patient={patient}
          onClose={() => setShowEmergency(false)}
          onSubmitted={handleEmergencySubmitted}
        />
      )}

      {toast && (
        <div
          role="status"
          style={{
            position: "fixed",
            top: "24px",
            right: "24px",
            zIndex: 10000,
            background: toast.type === "success" ? "#1A7A4A" : toast.type === "error" ? "#C0152A" : "#0A1628",
            color: "#FAF9F7",
            border: `1px solid ${toast.type === "success" ? "#2CA8A0" : toast.type === "error" ? "#8B1A2A" : "#1e293b"}`,
            padding: "14px 20px",
            fontFamily: "'DM Sans', sans-serif",
            fontSize: "13px",
            fontWeight: 600,
            boxShadow: "0 4px 20px rgba(0,0,0,0.5)",
            display: "flex",
            alignItems: "center",
            gap: 10,
          }}
        >
          {toast.type === "success" ? (
            <CheckCircle2 size={16} />
          ) : toast.type === "error" ? (
            <AlertTriangle size={16} />
          ) : (
            <Info size={16} />
          )}
          <span>{toast.message}</span>
        </div>
      )}

      {/* SIDEBAR */}
      <aside
        className="sidebar"
        style={{
          width: 248,
          background: "#0A1628",
          borderRight: "1px solid #1e293b",
          position: "sticky",
          top: 0,
          height: "100vh",
          display: "flex",
          flexDirection: "column",
          padding: "24px 0",
          flexShrink: 0,
          overflowY: "auto",
        }}
      >
        <div style={{ padding: "0 20px 18px" }}>
          <Logo />
          <div style={{ marginTop: 16 }}>
            <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600, color: "#FAF9F7" }}>
              {fullDisplayName}
            </div>
            <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#9CA3AF", marginTop: 3 }}>
              {sidebarMeta}
            </div>
            {patient.id && (
              <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: "#2CA8A0", marginTop: 4 }}>
                {patient.id} · Role: patient
              </div>
            )}
          </div>
        </div>

        <nav style={{ flex: 1, display: "flex", flexDirection: "column", gap: 2, padding: "0 8px" }}>
          {NAV.map((n) => {
            const IconComp = n.Icon;
            const isActive = active === n.id;
            return (
              <button
                key={n.id}
                onClick={() => setActive(n.id)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 12,
                  padding: "11px 12px",
                  background: isActive ? "#111827" : "transparent",
                  border: "none",
                  borderLeft: isActive ? "2px solid #C0152A" : "2px solid transparent",
                  cursor: "pointer",
                  width: "100%",
                  textAlign: "left",
                  color: isActive ? "#FAF9F7" : "#9CA3AF",
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 14,
                  fontWeight: 500,
                  borderRadius: "0 6px 6px 0",
                }}
              >
                <IconComp size={16} color={isActive ? "#2CA8A0" : "#9CA3AF"} />
                <span>{n.label}</span>
              </button>
            );
          })}
        </nav>

        <div style={{ padding: "12px 12px 18px", display: "flex", flexDirection: "column", gap: 10 }}>
          <button
            type="button"
            onClick={() => {
              setActive("home");
              setRequestSuccessBanner(null);
              setShowRequestForm(true);
            }}
            style={{
              width: "100%",
              background: "#2CA8A0",
              color: "#07111E",
              border: "none",
              padding: "11px 14px",
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 13,
              fontWeight: 700,
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
            }}
          >
            <Plus size={16} />
            <span>Create Blood Request</span>
          </button>

          <button
            type="button"
            onClick={() => setShowEmergency(true)}
            style={{
              width: "100%",
              background: "#C0152A",
              color: "#fff",
              border: "none",
              padding: "11px 14px",
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 12.5,
              fontWeight: 700,
              cursor: "pointer",
              letterSpacing: "0.5px",
              animation: "pulse-border 2s infinite",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
            }}
          >
            <AlertOctagon size={15} />
            <span>EMERGENCY REQUEST</span>
          </button>

          <div
            style={{
              borderTop: "1px solid #1e293b",
              paddingTop: 12,
              display: "flex",
              flexDirection: "column",
              gap: 10,
              paddingLeft: 8,
            }}
          >
            {(isDemoUser || DEMO_NAV_ENABLED) && (
              <a
                href="/demo"
                style={{
                  textDecoration: "none",
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: "0.8rem",
                  color: "#5EEAD4",
                  fontWeight: 600,
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <ArrowLeft size={14} />
                <span>Demo Portals</span>
              </a>
            )}
            <a
              href="/patient/search"
              style={{
                textDecoration: "none",
                fontFamily: "'DM Sans', sans-serif",
                fontSize: "0.8rem",
                color: "#FAF9F7",
                fontWeight: 600,
                display: "flex",
                alignItems: "center",
                gap: 8,
              }}
            >
              <Search size={14} />
              <span>Search Patient Profiles</span>
            </a>
            <button
              onClick={() => window.dispatchEvent(new Event("open-raksha-chat"))}
              style={{
                background: "none",
                border: "none",
                cursor: "pointer",
                fontFamily: "'DM Sans', sans-serif",
                fontSize: "0.8rem",
                color: "#2CA8A0",
                fontWeight: 600,
                padding: 0,
                textAlign: "left",
                display: "flex",
                alignItems: "center",
                gap: 8,
              }}
            >
              <Bot size={14} />
              <span>Raksha AI Assistant</span>
            </button>
            <a
              href="/"
              style={{
                textDecoration: "none",
                fontFamily: "'DM Sans', sans-serif",
                fontSize: "0.8rem",
                color: "#9CA3AF",
                fontWeight: 600,
                display: "flex",
                alignItems: "center",
                gap: 8,
              }}
            >
              <ArrowLeft size={14} />
              <span>Go to Homepage</span>
            </a>
            <button
              onClick={async () => {
                setPatient({ id: "", name: "", age: null, blood: "", family: "", hospital: "", city: "", coordinator: "", gender: "" });
                setPatientProfile(null);
                setDonors([]);
                setHistory([]);
                setHemoglobinHistory([]);
                setNextTransfusion("");
                await endCurrentSession().catch(() => false);
                window.location.replace("/signin");
              }}
              style={{
                background: "none",
                border: "none",
                cursor: "pointer",
                fontFamily: "'DM Sans', sans-serif",
                fontSize: "0.8rem",
                color: "#FCA5A5",
                padding: 0,
                textAlign: "left",
                display: "flex",
                alignItems: "center",
                gap: 8,
              }}
            >
              <LogOut size={14} />
              <span>Sign Out</span>
            </button>
          </div>

          <div
            style={{
              borderTop: "1px solid #1e293b",
              paddingTop: 12,
              display: "flex",
              flexDirection: "column",
              gap: 8,
              paddingLeft: 8,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "0.8rem", color: "#9CA3AF" }}>
              <Globe size={14} color="#2CA8A0" />
              <span style={{ fontSize: "0.75rem", textTransform: "uppercase", letterSpacing: "0.05em", fontWeight: 600 }}>
                Language
              </span>
            </div>
            <select
              aria-label="Language"
              value={language}
              onChange={(e) => setLanguage(e.target.value as Language)}
              style={{
                width: "100%",
                background: "#0D1B30",
                color: "#FAF9F7",
                border: "1px solid rgba(139, 26, 42, 0.4)",
                padding: "8px 12px",
                fontSize: "0.8rem",
                fontFamily: "'DM Sans', sans-serif",
                outline: "none",
                cursor: "pointer",
                borderRadius: "4px",
              }}
            >
              <option value="en">English</option>
              <option value="hi">हिन्दी (Hindi)</option>
              <option value="te">తెలుగు (Telugu)</option>
              <option value="mr">मराठी (Marathi)</option>
              <option value="ta">தமிழ் (Tamil)</option>
              <option value="bn">বাংলা (Bengali)</option>
              <option value="gu">ગુજરાતી (Gujarati)</option>
              <option value="pa">ਪੰਜਾਬੀ (Punjabi)</option>
              <option value="kn">ಕನ್ನಡ (Kannada)</option>
            </select>
          </div>
        </div>
      </aside>

      {/* MAIN */}
      <main className="main-scroll" style={{ flex: 1, overflowY: "auto", padding: "32px 32px" }}>
        <div style={{ maxWidth: 880, margin: "0 auto" }}>
          <EmailVerificationBanner
            email={userEmail}
            emailVerified={emailVerified}
            onVerified={refreshVerificationStatus}
          />
          {PANELS[active]}
          {active === "home" && (
            <PatientProgressTimeline
              requests={timelineRequests}
              state={timelineState}
              errorMessage={timelineError}
            />
          )}
        </div>
      </main>

      {/* MOBILE BOTTOM TABS */}
      <nav
        className="mobile-tabs"
        style={{
          display: "none",
          position: "fixed",
          bottom: 0,
          left: 0,
          right: 0,
          background: "#0A1628",
          borderTop: "1px solid #1e293b",
          padding: "8px 0 12px",
          zIndex: 100,
          justifyContent: "space-around",
        }}
      >
        {NAV.map((n) => {
          const IconComp = n.Icon;
          return (
            <button
              key={n.id}
              onClick={() => setActive(n.id)}
              style={{
                background: "transparent",
                border: "none",
                cursor: "pointer",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 4,
                color: active === n.id ? "#C0152A" : "#9CA3AF",
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 10,
              }}
            >
              <IconComp size={18} />
              <span>{n.label.split(" ")[0]}</span>
            </button>
          );
        })}
        <button
          onClick={() => setShowEmergency(true)}
          style={{
            background: "transparent",
            border: "none",
            cursor: "pointer",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 4,
            color: "#C0152A",
            fontFamily: "'DM Sans', sans-serif",
            fontSize: 10,
          }}
        >
          <AlertOctagon size={18} />
          <span>SOS</span>
        </button>
      </nav>
    </div>
  );
}
