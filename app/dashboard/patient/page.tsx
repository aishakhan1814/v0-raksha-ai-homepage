"use client";

import { useState, useEffect, useRef } from "react";
import { useLanguage, Language } from "@/context/LanguageContext";
import { endCurrentSession } from "@/lib/client-session";
import { EmailVerificationBanner } from "@/components/raksha/email-verification-banner";
import {
  PatientProgressTimeline,
  type PatientTimelineRequest,
} from "@/components/raksha/patient-timeline";
import {
  XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Area, AreaChart,
} from "recharts";

// â”€â”€ FONTS â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const FONT_URL =
  "https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,500;0,600;0,700;1,600;1,700&family=DM+Sans:wght@300;400;500;600&family=JetBrains+Mono:wght@400;500&display=swap";

// â”€â”€ TYPES â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
interface CountdownTime { d: number; h: number; m: number; s: number; }
interface HealthPoint { month: string; hb: number | null; }
interface HistoryRecord {
  id: string; date: string | null; units: number | null; hemoglobinBefore: number | null;
  hemoglobinAfter: number | null; donorId: string | null; reaction: boolean | null;
  center: string | null; source: string; verified: boolean;
}
interface HemoglobinMeasurement {
  id: string; value: number | null; measurementDate: string | null; recordedAt: string | null;
  source: "patient_self_reported" | "legacy_source_unknown"; verification: "verified" | "unverified";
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
interface CalendarEvent { type: "confirmed" | "outreach" | "unconfirmed" | "past"; label: string; }
interface NavItem { id: string; label: string; icon: string; }
interface StatCard { label: string; value: string | number; unit: string; color: string; note: string; }

// â”€â”€ HELPERS â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function useCountdown(targetDate: string): CountdownTime {
  const [t, setT] = useState<CountdownTime>({ d: 0, h: 0, m: 0, s: 0 });
  useEffect(() => {
    const tick = () => {
      const diff = new Date(targetDate).getTime() - Date.now();
      if (diff <= 0) return;
      setT({
        d: Math.floor(diff / 86400000),
        h: Math.floor((diff % 86400000) / 3600000),
        m: Math.floor((diff % 3600000) / 60000),
        s: Math.floor((diff % 60000) / 1000),
      });
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [targetDate]);
  return t;
}

const pad = (n: number) => String(n).padStart(2, "0");

// â”€â”€ MOCK DATA â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const PATIENT = { id: "", name: "", age: null as number | null, blood: "", family: "", hospital: "", city: "", coordinator: "", gender: "" };

const NAV: NavItem[] = [
  { id: "home", label: "Overview", icon: "âŠž" },
  { id: "calendar", label: "Calendar", icon: "â—ˆ" },
  { id: "donors", label: "Eligible Donors", icon: "â—‰" },
  { id: "history", label: "History", icon: "â–¤" },
  { id: "tracker", label: "Health Tracker", icon: "â—†" },
  { id: "passport", label: "Transfusion Passport", icon: "ðŸªª" },
];

// â”€â”€ LOGO â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function Logo() {
  return (
    <a href="/" style={{ display: "flex", alignItems: "center", gap: 10, textDecoration: "none", cursor: "pointer" }}>
      <svg viewBox="0 0 48 56" fill="none" xmlns="http://www.w3.org/2000/svg" width="36" height="42" style={{ flexShrink: 0 }}>
        <path d="M24 2L44 11V30C44 43 24 54 24 54C24 54 4 43 4 30V11L24 2Z" fill="#8B1A2A" />
        <path d="M24 14C24 14 17 22.5 17 27C17 30.87 20.13 34 24 34C27.87 34 31 30.87 31 27C31 22.5 24 14 24 14Z" fill="white" opacity="0.95" />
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

// â”€â”€ EMERGENCY MODAL â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function EmergencyModal({ patient, donors, onClose }: { patient: typeof PATIENT; donors: Donor[]; onClose: () => void }) {
  const [sent, setSent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const handleSend = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/request-donor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ patientId: patient.id })
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Emergency request could not be submitted");
      }
      setSent(true);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Emergency request could not be submitted");
    } finally {
      setLoading(false);
    }
  };
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.85)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
      <div style={{ background: "#111827", border: "1px solid #C0152A", borderRadius: 12, padding: 32, maxWidth: 480, width: "100%" }}>
        {!sent ? (
          <>
            {error && <p role="alert" style={{ color: "#FCA5A5", marginBottom: 12 }}>{error}</p>}
            <div style={{ fontSize: 32, marginBottom: 12 }}>ðŸ†˜</div>
            <div style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 26, fontWeight: 700, color: "#FAF9F7", marginBottom: 8 }}>Confirm Emergency Request</div>
            <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#9CA3AF", marginBottom: 8, lineHeight: 1.6 }}>
              This will immediately alert your coordinator <strong style={{ color: "#FAF9F7" }}>{patient.coordinator}</strong>, all confirmed donors in {patient.name}'s circle, and the nearest compatible blood bank.
            </div>
            <div style={{ background: "#0A1628", borderRadius: 8, padding: "12px 16px", marginBottom: 20, fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#6B7280", lineHeight: 1.6 }}>
              Patient: <span style={{ color: "#FAF9F7" }}>{patient.name} {patient.family.replace(" Family", "")}, {patient.blood}</span><br />
              Hospital: <span style={{ color: "#FAF9F7" }}>{patient.hospital}, {patient.city}</span><br />
              Trigger time: <span style={{ color: "#FAF9F7", fontFamily: "'JetBrains Mono', monospace" }}>{new Date().toLocaleTimeString("en-IN")}</span>
            </div>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <button onClick={handleSend} disabled={loading} style={{ flex: 1, background: "#C0152A", color: "#fff", border: "none", padding: "13px 20px", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600, cursor: "pointer", borderRadius: 0 }}>
                {loading ? "Sending Alertâ€¦" : "CONFIRM â€” TRIGGER NOW"}
              </button>
              <button onClick={onClose} style={{ background: "transparent", color: "#9CA3AF", border: "1px solid #6B7280", padding: "13px 20px", fontFamily: "'DM Sans', sans-serif", fontSize: 13, cursor: "pointer", borderRadius: 0 }}>
                Cancel
              </button>
            </div>
          </>
        ) : (
          <div style={{ textAlign: "center", padding: "16px 0" }}>
            <div style={{ fontSize: 48, marginBottom: 16 }}>âœ…</div>
            <div style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 26, fontWeight: 700, color: "#2CA8A0", marginBottom: 8 }}>Emergency Alert Sent</div>
            <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "#9CA3AF", lineHeight: 1.7 }}>
              {patient.coordinator} has been notified.<br />
              Circle donors alerted. Expected response: <span style={{ color: "#2CA8A0", fontFamily: "'JetBrains Mono', monospace" }}>~12 minutes</span>
            </div>
            <button onClick={onClose} style={{ marginTop: 20, background: "#2CA8A0", color: "#fff", border: "none", padding: "10px 28px", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, cursor: "pointer", borderRadius: 0 }}>Close</button>
          </div>
        )}
      </div>
    </div>
  );
}

// â”€â”€ RELIABILITY BAR â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function ReliabilityBar({ value }: { value: number }) {
  const [w, setW] = useState(0);
  useEffect(() => { const t = setTimeout(() => setW(value), 400); return () => clearTimeout(t); }, [value]);
  return (
    <div style={{ background: "#1e293b", borderRadius: 4, height: 6, overflow: "hidden" }}>
      <div style={{ height: "100%", width: `${w}%`, background: "#2CA8A0", borderRadius: 4, transition: "width 1.2s cubic-bezier(.34,1.56,.64,1)" }} />
    </div>
  );
}

// â”€â”€ EMERGENCY STRIP â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function EmergencyStrip({ patient, onTrigger }: { patient: typeof PATIENT; onTrigger: () => void }) {
  return (
    <div style={{ background: "rgba(192,21,42,0.12)", border: "1px solid #C0152A", borderRadius: 10, padding: "20px 24px", marginTop: 32 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
        <div>
          <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#C0152A", letterSpacing: "1.5px", textTransform: "uppercase", marginBottom: 4 }}>Emergency Protocol</div>
          <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#FAF9F7" }}>Is {patient.name}'s hemoglobin critically low or you have an urgent need?</div>
        </div>
        <button onClick={onTrigger} style={{ background: "#C0152A", color: "#fff", border: "none", padding: "12px 24px", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 700, cursor: "pointer", borderRadius: 0, display: "flex", alignItems: "center", gap: 8, letterSpacing: "0.5px" }}>
          ðŸ†˜ TRIGGER EMERGENCY REQUEST
        </button>
      </div>
    </div>
  );
}

// â”€â”€ PANEL 1 â€” HOME â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function PanelHome({ patient, countdown, nextTransfusion, onEmergency }: { patient: any; countdown: CountdownTime; nextTransfusion: string; onEmergency: () => void }) {
  const stats: StatCard[] = [
    { label: "Hemoglobin", value: "Unavailable", unit: "", color: "#2CA8A0", note: "No verified measurement available" },
    { label: "Days Since Last", value: "Unavailable", unit: "", color: "#D4A847", note: "No persisted transfusion record" },
    { label: "Window Opens", value: "Unavailable", unit: "", color: "#2CA8A0", note: "No schedule recorded" },
  ];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <div>
        <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#C0152A", letterSpacing: "1.8px", textTransform: "uppercase", marginBottom: 8 }}>Family Dashboard</div>
        <div style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 34, fontWeight: 700, color: "#FAF9F7", lineHeight: 1.2 }}>
          Good morning, {patient.family}.<br />
          <span style={{ color: "#9CA3AF", fontSize: 24, fontStyle: "italic" }}>Patient coordination overview</span>
        </div>
      </div>

      <div style={{ background: "#111827", borderTop: "2px solid #2CA8A0", borderRadius: "0 0 12px 12px", padding: 24 }}>
        <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 14, alignItems: "flex-start" }}>
          <div>
            <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#2CA8A0", letterSpacing: "1.5px", textTransform: "uppercase", marginBottom: 8 }}>Next Transfusion</div>
            <div style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 26, fontWeight: 700, color: "#FAF9F7" }}>
              {nextTransfusion ? new Date(nextTransfusion).toLocaleString() : "No scheduled appointment"}
            </div>
            <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "#9CA3AF", marginTop: 4 }}>{patient.hospital} Â· {patient.city}</div>
          </div>
          <div>
            <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 10, color: "#6B7280", letterSpacing: "1.2px", textTransform: "uppercase", marginBottom: 6, textAlign: "right" }}>Countdown</div>
            <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 20, color: "#D4A847", letterSpacing: 2, textAlign: "right" }}>
              {nextTransfusion ? `${pad(countdown.d)}d ${pad(countdown.h)}h ${pad(countdown.m)}m ${pad(countdown.s)}s` : "Unavailable"}
            </div>
          </div>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 14 }}>
        {stats.map((s) => (
          <div key={s.label} style={{ background: "#111827", border: "1px solid #1e293b", borderRadius: 12, padding: "18px 20px", borderLeft: `3px solid ${s.color}` }}>
            <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#6B7280", letterSpacing: "1.3px", textTransform: "uppercase", marginBottom: 8 }}>{s.label}</div>
            <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 30, color: s.color }}>{s.value}<span style={{ fontSize: 13, color: "#6B7280", marginLeft: 4 }}>{s.unit}</span></div>
            <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#6B7280", marginTop: 6 }}>{s.note}</div>
          </div>
        ))}
      </div>

      <div style={{ background: "#111827", borderLeft: "2px solid #2CA8A0", borderRadius: "0 12px 12px 0", padding: "16px 20px" }}>
        <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 10, color: "#2CA8A0", letterSpacing: "1.3px", textTransform: "uppercase", marginBottom: 6 }}>AI Insight</div>
        <div style={{ fontFamily: "'DM Sans', sans-serif", color: "#9CA3AF" }}>Clinical trend insights are unavailable until verified measurements are recorded.</div>
      </div>

      <EmergencyStrip patient={patient} onTrigger={onEmergency} />
    </div>
  );
}

// â”€â”€ PANEL 2 â€” CALENDAR â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
interface SelectedDay extends CalendarEvent { day: number; }

function PanelCalendar({ patient, onEmergency }: { patient: typeof PATIENT; onEmergency: () => void }) {
  const [selectedDay, setSelectedDay] = useState<SelectedDay | null>(null);
  const today = new Date();
  const year = today.getFullYear(), month = today.getMonth();
  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  const getEvent = (day: number): CalendarEvent | null => {
    const key = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    return null;
  };

  const eventStyles: Record<CalendarEvent["type"], { bg: string; color: string }> = {
    confirmed: { bg: "#2CA8A0", color: "#fff" },
    outreach: { bg: "#D4A847", color: "#0D0D0D" },
    unconfirmed: { bg: "#C0152A", color: "#fff" },
    past: { bg: "#8B1A2A", color: "#FAF9F7" },
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <div>
        <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#C0152A", letterSpacing: "1.8px", textTransform: "uppercase", marginBottom: 8 }}>{patient.name}'s Schedule</div>
        <div style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 32, fontWeight: 700, color: "#FAF9F7" }}>Transfusion Calendar</div>
      </div>

      <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
        {([["#2CA8A0", "Confirmed"], ["#D4A847", "Outreach"], ["#C0152A", "Unconfirmed"], ["#8B1A2A", "Past"]] as [string, string][]).map(([color, label]) => (
          <div key={label} style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <div style={{ width: 10, height: 10, borderRadius: "50%", background: color }} />
            <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#9CA3AF" }}>{label}</span>
          </div>
        ))}
      </div>

      <div style={{ background: "#111827", borderRadius: 12, padding: 20 }}>
        <div style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 20, fontWeight: 600, color: "#FAF9F7", marginBottom: 16, textAlign: "center" }}>June 2026</div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(7,1fr)", gap: 4, marginBottom: 8 }}>
          {["Sun","Mon","Tue","Wed","Thu","Fri","Sat"].map(d => (
            <div key={d} style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#6B7280", textAlign: "center", paddingBottom: 8 }}>{d}</div>
          ))}
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(7,1fr)", gap: 4 }}>
          {Array.from({ length: firstDay }).map((_, i) => <div key={`e-${i}`} />)}
          {Array.from({ length: daysInMonth }, (_, i) => i + 1).map(day => {
            const ev = getEvent(day);
            const isToday = day === today.getDate() && today.getMonth() === month && today.getFullYear() === year;
            const st = ev ? eventStyles[ev.type] : { bg: "transparent", color: "#9CA3AF" };
            return (
              <div key={day}
                onClick={() => setSelectedDay(ev ? { day, ...ev } : null)}
                style={{ background: st.bg, color: st.color, borderRadius: 6, padding: "8px 4px", textAlign: "center", cursor: ev ? "pointer" : "default", fontFamily: "'JetBrains Mono', monospace", fontSize: 13, border: isToday ? "1px solid #FAF9F7" : "1px solid transparent", transition: "opacity .15s" }}
                onMouseEnter={e => { if (ev) (e.currentTarget as HTMLDivElement).style.opacity = "0.8"; }}
                onMouseLeave={e => { (e.currentTarget as HTMLDivElement).style.opacity = "1"; }}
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
              <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#C0152A", letterSpacing: "1.3px", textTransform: "uppercase", marginBottom: 4 }}>June {selectedDay.day}, 2026</div>
              <div style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 20, fontWeight: 700, color: "#FAF9F7" }}>{selectedDay.label}</div>
              <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#9CA3AF", marginTop: 4 }}>
                {selectedDay.type === "confirmed" && "Transfusion confirmed. Compatible donor in circle attending."}
                {selectedDay.type === "outreach" && "Coordinator reaching out to backup donors."}
                {selectedDay.type === "unconfirmed" && "Donation window. Donor confirmation pending."}
              </div>
            </div>
            <button onClick={() => setSelectedDay(null)} style={{ background: "transparent", border: "none", color: "#6B7280", cursor: "pointer", fontSize: 18 }}>âœ•</button>
          </div>
        </div>
      )}
    </div>
  );
}

// â”€â”€ PANEL 3 â€” DONOR CIRCLE â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function PanelDonors({ patient, donors, onEmergency, onOpenChat }: { patient: typeof PATIENT; donors: Donor[]; onEmergency: () => void; onOpenChat: () => void }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <div>
        <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#C0152A", letterSpacing: "1.8px", textTransform: "uppercase", marginBottom: 8 }}>Your Network</div>
        <div style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 32, fontWeight: 700, color: "#FAF9F7" }}>Eligible Donors</div>
        <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#6B7280", marginTop: 4 }}>Compatibility-matched blood donors in your city.</div>
      </div>

      {donors.map(d => (
        <div key={d.id} style={{ background: "#111827", border: `1px solid ${d.eligible === false ? "rgba(192,21,42,0.3)" : (d.primary ? "#2CA8A0" : "#D4A847")}`, borderRadius: 12, padding: 24, opacity: d.eligible === false ? 0.75 : 1 }}>
          <div style={{ display: "flex", gap: 16, alignItems: "flex-start", flexWrap: "wrap" }}>
            <div style={{ width: 50, height: 50, borderRadius: "50%", background: d.eligible === false ? "#1e293b" : (d.primary ? "#8B1A2A" : "#1e293b"), display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "'JetBrains Mono', monospace", fontSize: 13, color: "#FAF9F7", flexShrink: 0 }}>
              {d.initials}
            </div>
            <div style={{ flex: 1 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 4 }}>
                <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 16, fontWeight: 600, color: "#FAF9F7" }}>{d.name}</div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <span style={{ padding: "2px 10px", fontFamily: "'DM Sans', sans-serif", fontSize: 10, fontWeight: 600, letterSpacing: "0.8px", background: d.eligible === false ? "rgba(107,114,128,0.15)" : (d.primary ? "rgba(44,168,160,0.15)" : "rgba(212,168,71,0.15)"), color: d.eligible === false ? "#6B7280" : (d.primary ? "#2CA8A0" : "#D4A847"), border: `1px solid ${d.eligible === false ? "#6B7280" : (d.primary ? "#2CA8A0" : "#D4A847")}` }}>
                    {d.eligible === false ? "DEFERRED" : "CANDIDATE"}
                  </span>
                  {d.matchScore !== undefined && (
                    <span style={{ padding: "2px 10px", fontFamily: "'DM Sans', sans-serif", fontSize: 10, fontWeight: 600, letterSpacing: "0.8px", background: "rgba(44,168,160,0.1)", color: "#2CA8A0", border: "1px solid rgba(44,168,160,0.4)" }}>
                      ML-RANKED
                    </span>
                  )}
                </div>
              </div>
              <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#9CA3AF" }}>{d.blood} Â· {d.city} Â· {d.donations} donations total</div>
              
              {/* Score Breakdown container if matchScore exists */}
              {d.matchScore !== undefined && d.scoreBreakdown && (
                <div style={{ background: "#0A1628", borderRadius: 8, padding: "12px 16px", marginTop: 14, borderLeft: `3px solid ${d.eligible === false ? "#C0152A" : "#2CA8A0"}` }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                    <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 10, color: "#6B7280", letterSpacing: "0.8px", textTransform: "uppercase", fontWeight: 600 }}>Score Breakdown</span>
                    <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12, color: d.eligible === false ? "#C0152A" : "#2CA8A0", fontWeight: "bold" }}>Match Score: {d.matchScore}/100</span>
                  </div>
                  <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#9CA3AF", lineHeight: 1.5 }}>
                    {d.scoreBreakdown.explanation}
                  </div>
                  {d.eligible === false && (
                    <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#C0152A", marginTop: 6, fontWeight: 600 }}>
                      âš ï¸ Safety deferral: Donor has not met the mandatory 90-day donation interval.
                    </div>
                  )}
                </div>
              )}

              {d.matchScore === undefined && (
                <div style={{ marginTop: 12 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 5 }}>
                    <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#6B7280" }}>Reliability</span>
                    <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: "#9CA3AF" }}>{d.reliability == null ? "No verified reliability score" : `${d.reliability}%`}</span>
                  </div>
                  {d.reliability != null && <ReliabilityBar value={d.reliability} />}
                </div>
              )}
            </div>
            <div style={{ textAlign: "right" }}>
              <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 600, color: d.eligible === false ? "#6B7280" : (d.status === "Confirmed" ? "#2CA8A0" : d.status === "Standby" ? "#D4A847" : "#9CA3AF") }}>
                {d.eligible === false ? "Deferred" : (d.status === "Confirmed" ? "âœ“ " + d.status : d.status)}
              </span>
            </div>
          </div>
        </div>
      ))}

      <div style={{ display: "flex", gap: 12 }}>
        <button onClick={onOpenChat} style={{ background: "transparent", color: "#2CA8A0", border: "1px solid #2CA8A0", padding: "10px 22px", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 500, cursor: "pointer", borderRadius: 0 }}>
          Message Coordinator â†’
        </button>
      </div>
      <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, fontWeight: 300, color: "#6B7280", fontStyle: "italic", lineHeight: 1.7 }}>
        Donor identities are protected under Raksha AI's privacy protocol. Contact is mediated through the care coordinator only.
      </div>
    </div>
  );
}

// â”€â”€ PANEL 4 â€” HISTORY â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function PanelHistory({ history, hemoglobinHistory, historyState }: { history: HistoryRecord[]; hemoglobinHistory: HemoglobinMeasurement[]; historyState: "loading" | "empty" | "records" | "unavailable" }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <div>
        <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#C0152A", letterSpacing: "1.8px", textTransform: "uppercase", marginBottom: 8 }}>Medical Records</div>
        <div style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 32, fontWeight: 700, color: "#FAF9F7" }}>Transfusion History</div>
      </div>
      {historyState === "unavailable" && <p role="alert" style={{ color: "#FCA5A5" }}>History is unavailable right now. Please retry later.</p>}
      {historyState === "loading" && <p style={{ color: "#9CA3AF" }}>Loading persisted history…</p>}
      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: "'DM Sans', sans-serif", fontSize: 13 }}>
          <thead>
            <tr style={{ borderBottom: "1px solid #1e293b" }}>
              {["Date","Units","Hb Before","Hb After","Donor","Reaction","Centre"].map(h => (
                <th key={h} style={{ padding: "10px 14px", textAlign: "left", fontFamily: "'DM Sans', sans-serif", fontSize: 10, color: "#6B7280", letterSpacing: "1.3px", textTransform: "uppercase", whiteSpace: "nowrap" }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {history.length === 0 && historyState === "empty" && <tr><td colSpan={7} style={{ padding: 24, color: "#9CA3AF", textAlign: "center" }}>No persisted transfusion records are available.</td></tr>}
            {history.map((r, i) => (
              <tr key={r.id} style={{ background: i % 2 === 0 ? "#111827" : "#0F1A2E" }}>
                <td style={{ padding: "12px 14px", color: "#FAF9F7", fontFamily: "'JetBrains Mono', monospace", fontSize: 12, whiteSpace: "nowrap" }}>{r.date && Number.isFinite(Date.parse(r.date)) ? new Date(r.date).toLocaleDateString() : "Not recorded"}</td>
                <td style={{ padding: "12px 14px", color: "#9CA3AF", textAlign: "center" }}>{r.units ?? "Not recorded"}</td>
                <td style={{ padding: "12px 14px", color: "#C0152A", fontFamily: "'JetBrains Mono', monospace", fontWeight: 500 }}>{r.hemoglobinBefore ?? "Not recorded"}</td>
                <td style={{ padding: "12px 14px", color: "#2CA8A0", fontFamily: "'JetBrains Mono', monospace", fontWeight: 500 }}>{r.hemoglobinAfter ?? "Not recorded"}</td>
                <td style={{ padding: "12px 14px", color: "#9CA3AF" }}>{r.donorId || "Not recorded"}</td>
                <td style={{ padding: "12px 14px" }}>
                  {r.reaction === true ? <span style={{ color: "#C0152A", fontSize: 11 }}>Reaction reported</span> : r.reaction === false ? <span style={{ color: "#9CA3AF", fontSize: 11 }}>No reaction reported</span> : <span style={{ color: "#9CA3AF", fontSize: 11 }}>Not recorded</span>}
                </td>
                <td style={{ padding: "12px 14px", color: "#6B7280", fontSize: 12 }}>{r.center || "Not recorded"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <section aria-label="Hemoglobin measurements" style={{ background: "#111827", border: "1px solid #1e293b", padding: 16 }}>
        <h3 style={{ color: "#FAF9F7", marginBottom: 8 }}>Hemoglobin measurements</h3>
        {historyState === "empty" && <p style={{ color: "#9CA3AF" }}>No persisted hemoglobin measurements are available.</p>}
        {hemoglobinHistory.map((measurement) => (
          <p key={measurement.id} style={{ color: "#9CA3AF", marginTop: 6 }}>
            {measurement.value ?? "Value not recorded"} {measurement.value === null ? "" : "g/dL"} · {measurement.measurementDate && Number.isFinite(Date.parse(measurement.measurementDate)) ? new Date(measurement.measurementDate).toLocaleDateString() : "Measurement date not recorded"} · {measurement.source === "patient_self_reported" ? "Patient-reported; not clinically verified" : "Legacy source unknown; unverified"}
          </p>
        ))}
      </section>
      <div>
        <button
          onClick={() => window.print()}
          style={{ background: "transparent", color: "#C0152A", border: "1px solid #C0152A", padding: "10px 24px", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 500, cursor: "pointer", borderRadius: 0 }}
          onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.background = "#C0152A"; (e.currentTarget as HTMLButtonElement).style.color = "#fff"; }}
          onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.background = "transparent"; (e.currentTarget as HTMLButtonElement).style.color = "#C0152A"; }}
        >
          Export for Doctor â†’
        </button>
      </div>
    </div>
  );
}

// â”€â”€ PANEL 5 â€” HEALTH TRACKER â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
interface TooltipProps { active?: boolean; payload?: Array<{ value: number }>; label?: string; }

function CustomTooltip({ active, payload, label }: TooltipProps) {
  if (!active || !payload?.length) return null;
  const v = payload[0]?.value;
  return (
    <div style={{ background: "#111827", border: "1px solid #1e293b", borderRadius: 8, padding: "10px 14px" }}>
      <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12, color: "#6B7280", marginBottom: 4 }}>{label}</div>
      <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 16, color: "#9CA3AF" }}>{v ?? "Unavailable"}{v !== null ? " g/dL" : ""}</div>
    </div>
  );
}

interface DotProps { cx?: number; cy?: number; payload?: HealthPoint; }

function CustomDot({ cx, cy, payload }: DotProps) {
  if (!payload || payload.hb === null || cx === undefined || cy === undefined) return null;
  return <circle cx={cx} cy={cy} r={4} fill="#2CA8A0" stroke="#0D0D0D" strokeWidth={2} />;
}

function PanelTracker({ healthData, transfusionCount, historyState }: { healthData: HealthPoint[]; transfusionCount: number; historyState: "loading" | "empty" | "records" | "unavailable" }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <div>
        <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#C0152A", letterSpacing: "1.8px", textTransform: "uppercase", marginBottom: 8 }}>Recorded Measurements</div>
        <div style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 32, fontWeight: 700, color: "#FAF9F7" }}>Health Tracker</div>
        <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#6B7280", marginTop: 4 }}>Only persisted measurements are shown. No clinical interpretation is provided.</div>
      </div>
      {historyState === "unavailable" && <p role="alert" style={{ color: "#FCA5A5" }}>Clinical history is unavailable right now.</p>}
      {historyState === "loading" && <p style={{ color: "#9CA3AF" }}>Loading persisted clinical history…</p>}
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
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 12 }}>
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
function PanelPassport({ patient, history, historyState }: { patient: typeof PATIENT; history: HistoryRecord[]; historyState: "loading" | "empty" | "records" | "unavailable" }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div>
        <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#2CA8A0", letterSpacing: "1.8px", textTransform: "uppercase", marginBottom: 8 }}>Patient Records</div>
        <div style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 32, fontWeight: 700, color: "#FAF9F7" }}>Transfusion History</div>
        <p style={{ color: "#9CA3AF", marginTop: 8 }}>This view shows records stored in RakshAI. Hospital verification and clinical validation are not integrated.</p>
      </div>
      <div style={{ background: "#111827", border: "1px solid #1e293b", borderRadius: 12, padding: 20 }}>
        <div style={{ color: "#6B7280", fontSize: 11, textTransform: "uppercase", marginBottom: 8 }}>Registration profile</div>
        <div style={{ color: "#FAF9F7" }}>Blood group: {patient.blood || "Not recorded"}</div>
        <div style={{ color: "#9CA3AF", fontSize: 12, marginTop: 4 }}>Profile value; not independently verified.</div>
      </div>
      {historyState === "loading" && <p style={{ color: "#9CA3AF" }}>Loading persisted history…</p>}
      {historyState === "unavailable" && <p role="alert" style={{ color: "#FCA5A5" }}>History is unavailable. No passport or transfer verification can be provided.</p>}
      {historyState === "empty" && <p style={{ color: "#9CA3AF" }}>No persisted transfusion records are available.</p>}
      {history.map((record) => (
        <article key={record.id} style={{ background: "#111827", border: "1px solid #1e293b", borderRadius: 10, padding: 16 }}>
          <h3 style={{ color: "#FAF9F7" }}>Transfusion · {record.date && Number.isFinite(Date.parse(record.date)) ? new Date(record.date).toLocaleDateString() : "Date not recorded"}</h3>
          <p style={{ color: "#9CA3AF", marginTop: 6 }}>Units: {record.units ?? "Not recorded"}; reaction: {record.reaction === true ? "reported" : record.reaction === false ? "none reported" : "not recorded"}.</p>
          <p style={{ color: "#9CA3AF", marginTop: 4 }}>Source: {record.source}; {record.verified ? "verified" : "not clinically verified"}.</p>
        </article>
      ))}
    </div>
  );
}
export default function PatientDashboard() {
  const { lang: language, setLang: setLanguage } = useLanguage();
  const translating = false;
  const [active, setActive] = useState<string>("home");
  const [showEmergency, setShowEmergency] = useState(false);
  const [patient, setPatient] = useState({
    id: "",
    name: "Loading...",
    age: null as number | null,
    blood: "",
    family: "Loading...",
    hospital: "",
    city: "",
    coordinator: "",
    gender: ""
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
  const countdown = useCountdown(nextTransfusion);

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

  const showToast = (message: string, type: "success" | "error" | "info" = "success") => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3000);
  };

  // Local chat state removed, using global ChatWidget instead

  useEffect(() => {
    const controller = new AbortController();
    async function loadData() {
      setPatient({ id: "", name: "", age: null, blood: "", family: "", hospital: "", city: "", coordinator: "", gender: "" });
      setDonors([]);
      setHistory([]);
      setHemoglobinHistory([]);
      setHistoryState("loading");
      setTimelineRequests([]);
      setTimelineState("loading");
      setTimelineError(undefined);
      setNextTransfusion("");
      try {
        let loggedInEmail = null;
        let loggedInUser = null;
        
        // Fetch session
        const meRes = await fetch("/api/auth/me", { cache: "no-store", signal: controller.signal });
        if (meRes.ok) {
          const meData = await meRes.json();
          if (meData.success && meData.user) {
            loggedInUser = meData.user;
            loggedInEmail = meData.user.email?.toLowerCase();
          }
        }

        if (!loggedInEmail || loggedInUser?.role !== "patient") { window.location.replace("/signin"); return; }

        setUserEmail(loggedInUser.email || loggedInEmail);
        setEmailVerified(typeof loggedInUser.emailVerified === "boolean" ? loggedInUser.emailVerified : null);

        let foundPatient = null;
        if (loggedInEmail) {
          const res = await fetch(`/api/patient/by-email/${encodeURIComponent(loggedInEmail)}`, { cache: "no-store", signal: controller.signal });
          if (res.ok) {
            const data = await res.json();
            if (data.success) {
              foundPatient = data.patient;
            }
          }
        }

        if (!foundPatient?.patientId || foundPatient.patientId !== loggedInUser.userId) { window.location.replace("/signin"); return; }
        let activeBlood = foundPatient.bloodGroup || "";
        let activeCity = foundPatient.city || "";
        let patientId = foundPatient.patientId;

        if (foundPatient) {
          activeBlood = foundPatient.bloodGroup;
          activeCity = foundPatient.city || foundPatient.address?.split(",")?.pop()?.trim() || "";
          setPatient({
            id: patientId,
            name: foundPatient.firstName,
            age: foundPatient.dob ? parseInt(String(new Date().getFullYear() - new Date(foundPatient.dob).getFullYear())) : null,
            blood: foundPatient.bloodGroup,
            family: foundPatient.lastName || "",
            hospital: foundPatient.hospital,
            city: activeCity,
            coordinator: foundPatient.hematologist || "",
            gender: foundPatient.gender || ""
          });
        }

        // Fetch appointments
        try {
          const aptRes = await fetch(`/api/appointments?patientId=${encodeURIComponent(patientId)}`, { cache: "no-store", signal: controller.signal });
          if (aptRes.ok) {
            const apts = await aptRes.json();
            if (Array.isArray(apts) && apts.length > 0) {
              const soonest = apts.sort((a: any, b: any) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime())[0];
              if (soonest) {
                setNextTransfusion(soonest.scheduledAt);
              }
            }
          }
        } catch (aptErr) {
          console.error("Failed to load appointments for patient:", aptErr);
        }

        // Fetch matches using local MongoDB API route /api/patient/X/matches
        try {
          const matchRes = await fetch(`/api/patient/${encodeURIComponent(patientId)}/matches`, { cache: "no-store", signal: controller.signal });
          if (matchRes.ok) {
            const matchData = await matchRes.json();
            if (Array.isArray(matchData) && matchData.length > 0) {
              setDonors(matchData);
            }
          }
        } catch (matchErr) {
          console.error("Match endpoint call failed:", matchErr);
        }

        // Fetch Transfusion History from MongoDB
        try {
          const historyRes = await fetch(`/api/patient/${encodeURIComponent(patientId)}/history`, { cache: "no-store", signal: controller.signal });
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

        // Fetch Patient Longitudinal Progress Timeline (C4)
        try {
          const timelineRes = await fetch(`/api/patient/${encodeURIComponent(patientId)}/timeline`, {
            cache: "no-store",
            signal: controller.signal,
          });
          if (timelineRes.ok) {
            const timelineData = await timelineRes.json();
            if (timelineData?.success && Array.isArray(timelineData.requests)) {
              setTimelineRequests(timelineData.requests);
              setTimelineState(timelineData.requests.length > 0 ? "ready" : "empty");
            } else {
              setTimelineState("error");
              setTimelineError("Unable to load request timeline.");
            }
          } else {
            setTimelineState("error");
            setTimelineError("Unable to load request timeline.");
          }
        } catch (timelineErr: any) {
          if (timelineErr?.name === "AbortError" || controller.signal.aborted) return;
          setTimelineState("error");
          setTimelineError("Unable to load request timeline.");
        }

        // Care memory chat history handled via global ChatWidget
      } catch (err: any) {
        if (err?.name === "AbortError" || controller.signal.aborted) return;
        console.error("Failed to load patient live dashboard data:", err);
      }
    }
    loadData();
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) window.location.reload(); };
    window.addEventListener("pageshow", onPageShow);
    return () => { controller.abort(); window.removeEventListener("pageshow", onPageShow); };
  }, []);

  const triggerEmergency = () => setShowEmergency(true);

  // Generate dynamic health data from history
  const dynamicHealthData: HealthPoint[] = [
    ...hemoglobinHistory.map((measurement) => ({
      month: measurement.measurementDate && Number.isFinite(Date.parse(measurement.measurementDate))
        ? new Date(measurement.measurementDate).toLocaleDateString()
        : "Measurement date not recorded",
      hb: measurement.value,
    })),
    ...history.flatMap((record) => [
      ...(record.hemoglobinBefore === null ? [] : [{ month: record.date ? `${new Date(record.date).toLocaleDateString()} (before)` : "Transfusion date not recorded (before)", hb: record.hemoglobinBefore }]),
      ...(record.hemoglobinAfter === null ? [] : [{ month: record.date ? `${new Date(record.date).toLocaleDateString()} (after)` : "Transfusion date not recorded (after)", hb: record.hemoglobinAfter }]),
    ]),
  ];

  const PANELS: Record<string, React.ReactNode> = {
    home: <PanelHome patient={patient} countdown={countdown} nextTransfusion={nextTransfusion} onEmergency={triggerEmergency} />,
    calendar: <PanelCalendar patient={patient} onEmergency={triggerEmergency} />,
    donors: <PanelDonors patient={patient} donors={donors} onEmergency={triggerEmergency} onOpenChat={() => window.dispatchEvent(new Event("open-raksha-chat"))} />,
    history: <PanelHistory history={history} hemoglobinHistory={hemoglobinHistory} historyState={historyState} />,
    tracker: <PanelTracker healthData={dynamicHealthData} transfusionCount={history.length} historyState={historyState} />,
    passport: <PanelPassport patient={patient} history={history} historyState={historyState} />,
  };

  return (
    <div style={{ display: "flex", minHeight: "100vh", fontFamily: "'DM Sans', sans-serif", background: "#0D0D0D", color: "#FAF9F7" }}>
      <style>{`
        @import url('${FONT_URL}');
        *{box-sizing:border-box;margin:0;padding:0;}
        ::-webkit-scrollbar{width:4px;}
        ::-webkit-scrollbar-track{background:#0A1628;}
        ::-webkit-scrollbar-thumb{background:#C0152A;border-radius:2px;}
        @keyframes pulse-border{0%,100%{box-shadow:0 0 0 1.5px #C0152A;}50%{box-shadow:0 0 0 3px #C0152A,0 0 12px rgba(192,21,42,0.4);}}
        @media(max-width:768px){.sidebar{display:none!important;}.mobile-tabs{display:flex!important;}.main-scroll{padding-bottom:80px!important;}.raksha-chat-widget{bottom:80px!important;right:16px!important;}}
      `}</style>

      {showEmergency && <EmergencyModal patient={patient} donors={donors} onClose={() => setShowEmergency(false)} />}

      {/* State-based Premium Toast Notification Banner */}
      {toast && (
        <div style={{
          position: "fixed",
          top: "24px",
          right: "24px",
          zIndex: 10000,
          background: toast.type === "success" ? "#1A7A4A" : toast.type === "error" ? "#C0152A" : "#0A1628",
          color: "#FAF9F7",
          border: `1px solid ${toast.type === "success" ? "#2CA8A0" : toast.type === "error" ? "#8B1A2A" : "#1e293b"}`,
          borderRadius: "0px",
          padding: "16px 24px",
          fontFamily: "'DM Sans', sans-serif",
          fontSize: "13px",
          fontWeight: 600,
          boxShadow: "0 4px 20px rgba(0,0,0,0.5)",
          display: "flex",
          alignItems: "center",
          gap: 12,
          animation: "slide-in 0.3s cubic-bezier(0.16, 1, 0.3, 1)"
        }}>
          <span>{toast.type === "success" ? "âœ“" : toast.type === "error" ? "âš " : "â„¹"}</span>
          <span>{toast.message}</span>
        </div>
      )}

      {/* SIDEBAR */}
      <aside className="sidebar" style={{ width: 240, background: "#0A1628", borderRight: "1px solid #1e293b", position: "sticky", top: 0, height: "100vh", display: "flex", flexDirection: "column", padding: "24px 0", flexShrink: 0 }}>
        <div style={{ padding: "0 20px 20px" }}>
          <Logo />
          <div style={{ marginTop: 18 }}>
            <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 500, color: "#FAF9F7" }}>{patient.family}</div>
            <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#6B7280", marginTop: 2 }}>Patient: {patient.name}, {patient.age}</div>
          </div>
        </div>

        <nav style={{ flex: 1, display: "flex", flexDirection: "column", gap: 2, padding: "0 8px" }}>
          {NAV.map(n => {
            const isActive = active === n.id;
            return (
              <button key={n.id} onClick={() => setActive(n.id)}
                style={{ display: "flex", alignItems: "center", gap: 12, padding: "11px 12px", background: isActive ? "#111827" : "transparent", border: "none", borderLeft: isActive ? "2px solid #C0152A" : "2px solid transparent", cursor: "pointer", width: "100%", textAlign: "left", color: isActive ? "#FAF9F7" : "#9CA3AF", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 500, borderRadius: "0 6px 6px 0", transition: "all .15s" }}
                onMouseEnter={e => { if (!isActive) (e.currentTarget as HTMLButtonElement).style.color = "#FAF9F7"; }}
                onMouseLeave={e => { if (!isActive) (e.currentTarget as HTMLButtonElement).style.color = "#9CA3AF"; }}
              >
                <span style={{ fontSize: 16, opacity: 0.9 }}>{n.icon}</span>{n.label}
              </button>
            );
          })}
        </nav>

        <div style={{ padding: "0 12px 20px", display: "flex", flexDirection: "column", gap: 12 }}>
          <button onClick={() => setShowEmergency(true)} style={{ width: "100%", background: "#C0152A", color: "#fff", border: "none", padding: "13px 14px", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 700, cursor: "pointer", borderRadius: 0, letterSpacing: "0.5px", animation: "pulse-border 2s infinite" }}>
            ðŸ†˜ EMERGENCY REQUEST
          </button>
          
          <div style={{ borderTop: "1px solid #1e293b", paddingTop: 12, display: "flex", flexDirection: "column", gap: 10, paddingLeft: 8 }}>
            <a href="/patient/search" style={{ textDecoration: "none", fontFamily: "'DM Sans', sans-serif", fontSize: "0.8rem", color: "#FAF9F7", fontWeight: 600 }}>
              ðŸ” Search Patient Profiles
            </a>
            <button onClick={() => window.dispatchEvent(new Event("open-raksha-chat"))} style={{ background: "none", border: "none", cursor: "pointer", fontFamily: "'DM Sans', sans-serif", fontSize: "0.8rem", color: "#2CA8A0", fontWeight: 600, padding: 0, textAlign: "left" }}>
              ðŸ¤– Raksha AI Assistant
            </button>
            <a href="/" style={{ textDecoration: "none", fontFamily: "'DM Sans', sans-serif", fontSize: "0.8rem", color: "#6B7280", fontWeight: 600 }}>
              â† Go to Homepage
            </a>
            <button onClick={async () => {
              setPatient({ id: "", name: "", age: null, blood: "", family: "", hospital: "", city: "", coordinator: "", gender: "" });
              setDonors([]); setHistory([]); setHemoglobinHistory([]); setNextTransfusion("");
              await endCurrentSession().catch(() => false);
              window.location.replace("/signin");
            }} style={{ background: "none", border: "none", cursor: "pointer", fontFamily: "'DM Sans', sans-serif", fontSize: "0.8rem", color: "#6B7280", padding: 0, textAlign: "left" }}>
              â† Log Out
            </button>
          </div>

          <div style={{ borderTop: "1px solid #1e293b", paddingTop: 12, display: "flex", flexDirection: "column", gap: 8, paddingLeft: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "0.8rem", color: "#6B7280" }}>
              <span>ðŸŒ</span>
              <span style={{ fontSize: "0.75rem", textTransform: "uppercase", letterSpacing: "0.05em", fontWeight: 600 }}>Language</span>
              {translating && <span className="w-1.5 h-1.5 rounded-full bg-raksha-teal animate-pulse" style={{ backgroundColor: '#2CA8A0', display: 'inline-block' }} />}
            </div>
            <select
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
                borderRadius: "4px"
              }}
            >
              <option value="en">English</option>
              <option value="hi">à¤¹à¤¿à¤¨à¥à¤¦à¥€ (Hindi)</option>
              <option value="te">à°¤à±†à°²à±à°—à± (Telugu)</option>
              <option value="mr">à¤®à¤°à¤¾à¤ à¥€ (Marathi)</option>
              <option value="ta">à®¤à®®à®¿à®´à¯ (Tamil)</option>
              <option value="bn">à¦¬à¦¾à¦‚à¦²à¦¾ (Bengali)</option>
              <option value="gu">àª—à«àªœàª°àª¾àª¤à«€ (Gujarati)</option>
              <option value="pa">à¨ªà©°à¨œà¨¾à¨¬à©€ (Punjabi)</option>
              <option value="kn">à²•à²¨à³à²¨à²¡ (Kannada)</option>
            </select>
          </div>
        </div>
      </aside>

      {/* MAIN */}
      <main className="main-scroll" style={{ flex: 1, overflowY: "auto", padding: "36px 32px" }}>
        <div style={{ maxWidth: 860, margin: "0 auto" }}>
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
      <nav className="mobile-tabs" style={{ display: "none", position: "fixed", bottom: 0, left: 0, right: 0, background: "#0A1628", borderTop: "1px solid #1e293b", padding: "8px 0 12px", zIndex: 100, justifyContent: "space-around" }}>
        {NAV.map(n => (
          <button key={n.id} onClick={() => setActive(n.id)}
            style={{ background: "transparent", border: "none", cursor: "pointer", display: "flex", flexDirection: "column", alignItems: "center", gap: 3, color: active === n.id ? "#C0152A" : "#6B7280", fontFamily: "'DM Sans', sans-serif", fontSize: 10 }}>
            <span style={{ fontSize: 20 }}>{n.icon}</span>
            {n.label.split(" ")[0]}
          </button>
        ))}
        <button onClick={() => setShowEmergency(true)}
          style={{ background: "transparent", border: "none", cursor: "pointer", display: "flex", flexDirection: "column", alignItems: "center", gap: 3, color: "#C0152A", fontFamily: "'DM Sans', sans-serif", fontSize: 10, animation: "pulse-border 2s infinite" }}>
          <span style={{ fontSize: 20 }}>ðŸ†˜</span>SOS
        </button>
      </nav>
    </div>
  );
}
