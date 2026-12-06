"use client";

import { useState, useEffect, useRef } from "react";
import { useLanguage, Language } from "@/context/LanguageContext";
import { clearPrivateClientState, endCurrentSession } from "@/lib/client-session";
import { EmailVerificationBanner } from "@/components/raksha/email-verification-banner";

// â”€â”€â”€ TYPES â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
type Panel = "home" | "impact" | "circle" | "badges" | "community";

// â”€â”€â”€ MOCK DATA â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const DEFAULT_DONOR: { name: string; bloodGroup: string; city: string; totalDonations: number | null; missedAppointments: number | null; streakMonths: number | null; registrationDate: string; donorId?: string; lastDonated?: string } = { name: "", bloodGroup: "â€”", city: "â€”", totalDonations: null, missedAppointments: null, streakMonths: null, registrationDate: "" };
const ACTIVITY: any[] = [];
const HISTORY: any[] = [];
const BADGES: any[] = [];
const DRIVES: any[] = [];
const POSTS: any[] = [];

const NAV: { id: Panel; icon: string; label: string }[] = [
  { id: "home",      icon: "ðŸ ", label: "My Dashboard" },
  { id: "impact",    icon: "ðŸ©¸", label: "My Impact" },
  { id: "circle",    icon: "ðŸ‘¥", label: "My Patient Circle" },
  { id: "badges",    icon: "ðŸ…", label: "Badges & Milestones" },
  { id: "community", icon: "ðŸ’¬", label: "Community" },
];

// â”€â”€â”€ HOOKS â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function useCountdown(target: string) {
  const [d, setD] = useState({ days: 0, hours: 0, mins: 0, secs: 0 });
  useEffect(() => {
    const tick = () => {
      const ms = new Date(target).getTime() - Date.now();
      if (ms <= 0) return;
      const s = Math.floor(ms / 1000);
      setD({ days: Math.floor(s / 86400), hours: Math.floor((s % 86400) / 3600), mins: Math.floor((s % 3600) / 60), secs: s % 60 });
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [target]);
  return d;
}

// â”€â”€â”€ SHIELD SVG â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function Shield({ size = 36 }: { size?: number }) {
  return (
    <svg viewBox="0 0 48 56" fill="none" width={size} height={Math.round(size * 1.17)}>
      <path d="M24 2L44 11V30C44 43 24 54 24 54S4 43 4 30V11Z" fill="#8B1A2A" />
      <path d="M24 14C24 14 17 22.5 17 27C17 30.87 20.13 34 24 34C27.87 34 31 30.87 31 27C31 22.5 24 14 24 14Z" fill="white" opacity="0.95" />
      <path d="M16 39Q20 36 24 39Q28 42 32 39" stroke="#2CA8A0" strokeWidth="1.8" strokeLinecap="round" fill="none" />
      <path d="M18 44Q21 41.5 24 44Q27 46.5 30 44" stroke="#E8897A" strokeWidth="1.5" strokeLinecap="round" fill="none" />
    </svg>
  );
}

// â”€â”€â”€ SHARED STYLES â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const F = { display: "'DM Sans',sans-serif", serif: "'Cormorant Garamond',serif", mono: "'JetBrains Mono',monospace" };
const card = (border = "#1e293b"): React.CSSProperties => ({ background: "#111827", border: `1px solid ${border}`, borderRadius: 12, padding: "24px" });
const label: React.CSSProperties = { fontFamily: F.display, fontSize: "0.68rem", fontWeight: 600, letterSpacing: "0.18em", color: "#9B2335", textTransform: "uppercase" as const, marginBottom: 12, display: "block" };
const btn = (bg = "#C0152A", fg = "#FAF9F7"): React.CSSProperties => ({ background: bg, color: fg, border: "none", fontFamily: F.display, fontWeight: 600, fontSize: "0.85rem", padding: "11px 22px", cursor: "pointer", letterSpacing: "0.03em", transition: "background 0.2s" });

// â”€â”€â”€ SIDEBAR â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function Sidebar({ donor, active, go, onSignOut }: { donor: typeof DEFAULT_DONOR; active: Panel; go: (p: Panel) => void; onSignOut: () => void }) {
  const { lang: language, setLang: setLanguage } = useLanguage();
  const translating = false;
  const initial = donor.name ? donor.name.charAt(0).toUpperCase() : "D";
  return (
    <aside style={{ width: 240, minHeight: "100vh", background: "#0A1628", borderRight: "1px solid #1e293b", display: "flex", flexDirection: "column", position: "fixed", top: 0, left: 0, bottom: 0, zIndex: 50, overflowY: "auto" }}>
      {/* Logo + profile */}
      <div style={{ padding: "24px 20px", borderBottom: "1px solid #1e293b" }}>
        <a href="/" style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 20, textDecoration: "none" }}>
          <Shield size={34} />
          <div>
            <div style={{ display: "flex", gap: 3, alignItems: "baseline" }}>
              <span style={{ fontFamily: F.serif, fontWeight: 700, fontSize: "1.15rem", color: "#FAF9F7" }}>Raksha</span>
              <span style={{ fontFamily: F.serif, fontWeight: 700, fontSize: "1.15rem", color: "#2CA8A0" }}>AI</span>
            </div>
            <div style={{ fontFamily: F.display, fontSize: "0.58rem", color: "#6B7280", letterSpacing: "0.1em", textTransform: "uppercase" }}>Donor Portal</div>
          </div>
        </a>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ width: 40, height: 40, borderRadius: "50%", background: "linear-gradient(135deg,#8B1A2A,#0A1628)", display: "flex", alignItems: "center", justifyContent: "center", color: "#FAF9F7", fontFamily: F.serif, fontWeight: 700, fontSize: "0.9rem", border: "2px solid #C0152A", flexShrink: 0 }}>{initial}</div>
          <div>
            <div style={{ fontFamily: F.display, fontWeight: 500, fontSize: "0.875rem", color: "#FAF9F7" }}>{donor.name}</div>
            <span style={{ background: "#C0152A", color: "#FAF9F7", fontFamily: F.mono, fontSize: "0.62rem", fontWeight: 600, padding: "2px 8px", letterSpacing: "0.06em" }}>{donor.bloodGroup}</span>
          </div>
        </div>
      </div>

      {/* Nav */}
      <nav style={{ flex: 1, paddingTop: 12 }}>
        {NAV.map(n => (
          <button key={n.id} onClick={() => go(n.id)} style={{ width: "100%", display: "flex", alignItems: "center", gap: 12, padding: "12px 20px", background: active === n.id ? "rgba(192,21,42,0.08)" : "none", border: "none", borderLeft: `2px solid ${active === n.id ? "#C0152A" : "transparent"}`, cursor: "pointer", textAlign: "left", transition: "all 0.18s" }}>
            <span style={{ fontSize: 15 }}>{n.icon}</span>
            <span style={{ fontFamily: F.display, fontWeight: 500, fontSize: "0.875rem", color: active === n.id ? "#FAF9F7" : "#9CA3AF" }}>{n.label}</span>
          </button>
        ))}
      </nav>

      {/* Emergency pill */}
      <div style={{ padding: "0 14px 14px" }}>
        <div style={{ background: "#2CA8A0", padding: "8px 12px", borderRadius: 4, display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#FAF9F7", display: "inline-block", animation: "blink 1.5s infinite" }} />
          <span style={{ fontFamily: F.display, fontSize: "0.65rem", fontWeight: 600, color: "#FAF9F7", letterSpacing: "0.06em" }}>EMERGENCY BROADCAST: ACTIVE</span>
        </div>
      </div>

      {/* Logout */}
      <div style={{ padding: "14px 20px", borderTop: "1px solid #1e293b", display: "flex", flexDirection: "column", gap: 10 }}>
        <a href="/" style={{ textDecoration: "none", fontFamily: F.display, fontSize: "0.8rem", color: "#2CA8A0", fontWeight: 600 }}>â† Go to Homepage</a>
        <button onClick={onSignOut} style={{ background: "none", border: "none", cursor: "pointer", fontFamily: F.display, fontSize: "0.8rem", color: "#6B7280", padding: 0, textAlign: "left" }}>â† Log Out</button>
        <div style={{ fontFamily: F.display, fontSize: "0.62rem", color: "#374151" }}>Demo Â· v1.0</div>

        <div style={{ borderTop: "1px solid #1e293b", paddingTop: 12, display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "0.8rem", color: "#6B7280" }}>
            <span>ðŸŒ</span>
            <span style={{ fontSize: "0.75rem", textTransform: "uppercase", letterSpacing: "0.05em", fontWeight: 600, fontFamily: F.display }}>Language</span>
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
              fontFamily: F.display,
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
  );
}

// â”€â”€â”€ MOBILE TABS â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function Tabs({ active, go }: { active: Panel; go: (p: Panel) => void }) {
  return (
    <div style={{ display: "flex", position: "fixed", bottom: 0, left: 0, right: 0, background: "#0A1628", borderTop: "1px solid #1e293b", zIndex: 50, padding: "6px 0 8px" }}>
      {NAV.map(n => (
        <button key={n.id} onClick={() => go(n.id)} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 3, background: "none", border: "none", cursor: "pointer", padding: "4px 0" }}>
          <span style={{ fontSize: 17 }}>{n.icon}</span>
          <span style={{ fontFamily: F.display, fontSize: "0.55rem", color: active === n.id ? "#C0152A" : "#6B7280", fontWeight: active === n.id ? 600 : 400 }}>{n.label.split(" ")[0]}</span>
        </button>
      ))}
    </div>
  );
}

// â”€â”€â”€ PANEL HEADER â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function PHeader({ sub, title }: { sub: string; title: string }) {
  return (
    <div style={{ padding: "28px 36px 20px", borderBottom: "1px solid #1e293b", marginBottom: 28 }}>
      <span style={label}>{sub}</span>
      <h1 style={{ fontFamily: F.serif, fontSize: "1.9rem", fontWeight: 700, color: "#FAF9F7", margin: 0, letterSpacing: "-0.5px" }}>{title}</h1>
    </div>
  );
}

function PanelHome({ 
  donor, 
  appointment, 
  onConfirmAppointment, 
  notifications 
}: { 
  donor: any; 
  appointment: any; 
  onConfirmAppointment: () => void; 
  notifications: any[]; 
}) {
  const targetDate = appointment ? appointment.scheduledAt : "";
  const cd = useCountdown(targetDate);

  return (
    <div style={{ padding: "0 36px" }}>
      {/* Welcome card */}
      <div style={{ background: "linear-gradient(135deg,#0A1628,#0F1E35)", border: "1px solid #8B1A2A", borderRadius: 14, padding: "36px 32px", marginBottom: 20 }}>
        <span style={label}>GOOD MORNING</span>
        <h2 style={{ fontFamily: F.serif, fontSize: "2rem", fontWeight: 700, color: "#FAF9F7", margin: "0 0 8px", letterSpacing: "-0.5px" }}>
          Welcome back, <span style={{ fontStyle: "italic", color: "#F5ECD7" }}>{donor.name ? donor.name.split(" ")[0] : "Donor"}.</span>
        </h2>
        <p style={{ fontFamily: F.display, fontSize: "0.9rem", color: "#9CA3AF", margin: 0 }}>
          {appointment 
            ? `Next donation in ${cd.days}d ${cd.hours}h. Patient is counting on you.` 
            : "No upcoming transfusion appointment scheduled."}
        </p>
      </div>

      {/* Stats */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 14, marginBottom: 20 }}>
        {[
          { label: "Total Donations", value: donor.totalDonations == null ? "Unavailable" : String(donor.totalDonations), color: "#C0152A" },
          { label: "Patient in Circle", value: appointment?.patientName || "None", color: "#FAF9F7" },
          { label: "Missed Appointments", value: donor.missedAppointments == null ? "Unavailable" : String(donor.missedAppointments), color: "#2CA8A0" },
        ].map((s, i) => (
          <div key={i} style={card()}>
            <div style={{ fontFamily: F.display, fontSize: "0.68rem", color: "#6B7280", letterSpacing: "0.1em", textTransform: "uppercase", marginBottom: 10 }}>{s.label}</div>
            <div style={{ fontFamily: F.mono, fontSize: "1.75rem", fontWeight: 600, color: s.color, lineHeight: 1 }}>{s.value}</div>
          </div>
        ))}
      </div>

      <div style={card()}><span style={label}>RETROSPECTIVE ASSESSMENT</span><p style={{ color: "#9CA3AF" }}>Unavailable until measured donor activity fields are recorded. This assessment does not determine clinical eligibility.</p></div>

      {/* Appointment */}
      {appointment && (
        <div style={{ ...card("#8B1A2A"), marginBottom: 20 }}>
          <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 16, marginBottom: 20 }}>
            <div>
              <span style={label}>NEXT DONATION</span>
              <div style={{ fontFamily: F.display, fontWeight: 600, fontSize: "1rem", color: "#FAF9F7", marginBottom: 4 }}>
                {new Date(appointment.scheduledAt).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })} Â· {new Date(appointment.scheduledAt).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}
              </div>
              <div style={{ fontFamily: F.display, fontSize: "0.85rem", color: "#6B7280" }}>
                {appointment.hospitalName} Â· Patient: <span style={{ color: "#E8897A" }}>{appointment.patientName}</span>
              </div>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              {[{ v: cd.days, l: "days" }, { v: cd.hours, l: "hrs" }, { v: cd.mins, l: "min" }, { v: cd.secs, l: "sec" }].map(u => (
                <div key={u.l} style={{ background: "#0A1628", border: "1px solid #1e293b", borderRadius: 8, padding: "10px 12px", textAlign: "center", minWidth: 50 }}>
                  <div style={{ fontFamily: F.mono, fontSize: "1.2rem", color: "#D4A847", lineHeight: 1 }}>{String(u.v).padStart(2, "0")}</div>
                  <div style={{ fontFamily: F.display, fontSize: "0.6rem", color: "#6B7280", marginTop: 3 }}>{u.l}</div>
                </div>
              ))}
            </div>
          </div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            {appointment.donorConfirmed
              ? <div style={{ ...btn("#2CA8A0"), cursor: "default" }}>âœ“ Confirmed â€” See You There!</div>
              : <button onClick={onConfirmAppointment} style={btn("#2CA8A0")}>Confirm I'll Be There âœ“</button>
            }
            <button style={{ background: "transparent", color: "#9CA3AF", border: "1px solid #374151", fontFamily: F.display, fontSize: "0.85rem", padding: "11px 20px", cursor: "pointer" }}>Need to Reschedule</button>
          </div>
        </div>
      )}

      {/* Activity */}
      <div style={card()}>
        <span style={label}>RECENT ACTIVITY</span>
        {notifications.length > 0 ? (
          notifications.map((n, i) => (
            <div key={n.notificationId || i} style={{ display: "flex", gap: 14, padding: "13px 0 13px 14px", borderLeft: `2px solid ${n.type === "milestone" ? "#D4A847" : n.type === "reminder" ? "#6B7280" : "#C0152A"}`, borderBottom: i < notifications.length - 1 ? "1px solid #1e293b" : "none" }}>
              <span style={{ fontSize: 17, flexShrink: 0 }}>
                {n.type === "milestone" ? "ðŸ…" : n.type === "reminder" ? "ðŸ””" : "ðŸ©¸"}
              </span>
              <div>
                <div style={{ fontFamily: F.display, fontSize: "0.875rem", color: "#FAF9F7", lineHeight: 1.5 }}>{n.message}</div>
                <div style={{ fontFamily: F.mono, fontSize: "0.68rem", color: "#6B7280", marginTop: 3 }}>
                  {new Date(n.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })} Â· {new Date(n.createdAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}
                </div>
              </div>
            </div>
          ))
        ) : (
          <div style={{ fontFamily: F.display, fontSize: "0.875rem", color: "#6B7280", textAlign: "center", padding: "20px 0" }}>No recent activity.</div>
        )}
      </div>
    </div>
  );
}

// â”€â”€â”€ PANEL 2 â€” IMPACT â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function PanelImpact({ donor, transfusions }: { donor: any; transfusions: any[] }) {
  const measuredOutcomes = transfusions.filter((t) => t.hemoglobinAfter !== null && t.hemoglobinAfter !== undefined && t.hemoglobinAfter !== "" && t.hemoglobinBefore !== null && t.hemoglobinBefore !== undefined && t.hemoglobinBefore !== "" && Number.isFinite(Number(t.hemoglobinAfter)) && Number.isFinite(Number(t.hemoglobinBefore)));
  const totalHb = measuredOutcomes.reduce((sum, t) => sum + (Number(t.hemoglobinAfter) - Number(t.hemoglobinBefore)), 0);

  return (
    <div style={{ padding: "0 36px" }}>
      <div style={{ background: "linear-gradient(135deg,#0A1628,#0F1E35)", border: "1px solid #2CA8A0", borderRadius: 14, padding: "32px", marginBottom: 20 }}>
        <span style={label}>YOUR IMPACT</span>
        <h2 style={{ fontFamily: F.serif, fontSize: "1.8rem", fontWeight: 700, color: "#FAF9F7", margin: "0 0 6px" }}>Your blood has <span style={{ fontStyle: "italic" }}>traveled far.</span></h2>
        <p style={{ fontFamily: F.display, fontSize: "0.875rem", color: "#9CA3AF", margin: 0 }}>Only recorded donation outcomes are shown here.</p>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 14, marginBottom: 20 }}>
        {[
          { val: measuredOutcomes.length ? `${totalHb.toFixed(1)} g/dL` : "Unavailable", sub: "Recorded hemoglobin change across donations" },
          { val: donor.totalDonations == null ? "Unavailable" : String(donor.totalDonations), sub: "Recorded completed donations" },
          { val: donor.streakMonths == null ? "Unavailable" : `${donor.streakMonths}mo`, sub: "Recorded active streak" },
        ].map((s, i) => (
          <div key={i} style={card()}>
            <div style={{ fontFamily: F.mono, fontSize: "1.75rem", color: "#2CA8A0", lineHeight: 1, marginBottom: 8 }}>{s.val}</div>
            <div style={{ fontFamily: F.display, fontSize: "0.78rem", color: "#6B7280", lineHeight: 1.5 }}>{s.sub}</div>
          </div>
        ))}
      </div>

      <div style={{ ...card(), marginBottom: 20 }}>
        <span style={label}>DONATION HISTORY</span>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>{["Date", "Hb Before", "Hb After", "Units"].map(h => <th key={h} style={{ fontFamily: F.display, fontSize: "0.65rem", fontWeight: 600, color: "#6B7280", letterSpacing: "0.1em", textTransform: "uppercase", padding: "0 14px 12px 0", textAlign: "left", borderBottom: "1px solid #1e293b" }}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {transfusions.length > 0 ? (
                transfusions.map((d, i) => (
                  <tr key={d.transfusionId || i} style={{ borderBottom: i < transfusions.length - 1 ? "1px solid #1e293b" : "none" }}>
                    <td style={{ padding: "11px 14px 11px 0", fontFamily: F.display, fontSize: "0.85rem", color: "#FAF9F7" }}>
                      {new Date(d.date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                    </td>
                    <td style={{ padding: "11px 14px 11px 0", fontFamily: F.mono, fontSize: "0.82rem", color: "#C0152A" }}>{d.hemoglobinBefore}</td>
                    <td style={{ padding: "11px 14px 11px 0", fontFamily: F.mono, fontSize: "0.82rem", color: "#2CA8A0" }}>{d.hemoglobinAfter}</td>
                    <td style={{ padding: "11px 0", fontFamily: F.mono, fontSize: "0.82rem", color: "#9CA3AF" }}>{d.units}u</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={4} style={{ padding: "28px 0", textAlign: "center", fontFamily: F.display, fontSize: "0.875rem", color: "#6B7280" }}>
                    No donation records found. Once your first donation is complete, your medical impact will be recorded here.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <p style={{ fontFamily: F.display, fontSize: "0.82rem", color: "#6B7280" }}>Impact letters are unavailable because no connected generation or delivery service is configured.</p>
    </div>
  );
}

// â”€â”€â”€ PANEL 3 â€” CIRCLE â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function PanelCircle() {
  return (
    <div style={{ padding: "0 36px" }}>
      <div style={{ ...card(), textAlign: "center", padding: "40px 20px" }}>
        <span style={label}>MY PATIENT CIRCLE</span>
        <p style={{ fontFamily: F.display, fontSize: "0.875rem", color: "#6B7280", margin: "12px 0 0" }}>
          Patient assignments and compatibility results are unavailable until persisted coordinator assignments are connected.
        </p>
      </div>
    </div>
  );
}

function PanelBadges() {
  return (
    <div style={{ padding: "0 36px" }}>
      <div style={card()}>
        <span style={label}>YOUR BADGE COLLECTION</span>
        <p style={{ fontFamily: F.display, fontSize: "0.875rem", color: "#6B7280", margin: 0 }}>
          Badge progress is unavailable until confirmed donation and assignment records are connected.
        </p>
      </div>
    </div>
  );
}

function PanelCommunity() {
  return (
    <div style={{ padding: "0 36px" }}>
      <div style={card()}>
        <span style={label}>COMMUNITY</span>
        <p style={{ fontFamily: F.display, fontSize: "0.875rem", color: "#6B7280", margin: 0 }}>
          Community posts, donation drives, and registrations are unavailable because no connected service provides these records.
        </p>
      </div>
    </div>
  );
}

export default function DonorDashboard() {
  const loadGeneration = useRef(0);
  const [panel, setPanel] = useState<Panel>("home");
  const [userEmail, setUserEmail] = useState("");
  const [emailVerified, setEmailVerified] = useState<boolean | null>(null);
  const [donor, setDonor] = useState<any>({
    ...DEFAULT_DONOR
  });
  const [appointment, setAppointment] = useState<any>(null);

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
  const [notifications, setNotifications] = useState<any[]>([]);
  const [transfusions, setTransfusions] = useState<any[]>([]);
  const [patient, setPatient] = useState<any>(null);
  const [loadingConfirm, setLoadingConfirm] = useState(false);
  const handleSignOut = async () => {
    setDonor(DEFAULT_DONOR); setAppointment(null); setNotifications([]); setTransfusions([]);
    await endCurrentSession().catch(() => false);
    window.location.replace("/signin");
  };

  const confirmAppointment = async () => {
    if (!appointment || loadingConfirm) return;
    setLoadingConfirm(true);
    try {
      const res = await fetch(`/api/appointments/${appointment.appointmentId}/confirm`, {
        method: "PUT"
      });
      if (res.ok) {
        setAppointment((prev: any) => ({
          ...prev,
          donorConfirmed: true,
          status: "confirmed"
        }));
      }
    } catch (err) {
      console.error("Failed to confirm appointment:", err);
    } finally {
      setLoadingConfirm(false);
    }
  };

  useEffect(() => {
    async function loadData() {
      const generation = ++loadGeneration.current;
      setAppointment(null); setNotifications([]); setTransfusions([]); setPatient(null);
      setDonor(DEFAULT_DONOR);
      setUserEmail(""); setEmailVerified(null);
      const meRes = await fetch("/api/auth/me", { cache: "no-store" });
      const meData = meRes.ok ? await meRes.json() : null;
      if (!meData?.success || meData.user?.role !== "donor") { clearPrivateClientState(); window.location.replace("/signin"); return; }
      const loggedInUser = meData.user;
      setUserEmail(typeof loggedInUser.email === "string" ? loggedInUser.email : "");
      setEmailVerified(typeof loggedInUser.emailVerified === "boolean" ? loggedInUser.emailVerified : null);      try {
        // 2. Fetch authenticated donor profile directly via secure session
        const profileRes = await fetch("/api/donor/profile", { cache: "no-store" });
        if (generation !== loadGeneration.current) return;
        if (profileRes.ok) {
          const profileData = await profileRes.json();
          if (profileData.success && profileData.donor) {
            const dbDonor = profileData.donor;
            const liveTotal = dbDonor.totalDonations ?? null;
            const liveStreak = dbDonor.streakMonths ?? null;

            setDonor({
              name: dbDonor.name || "",
              bloodGroup: dbDonor.bloodGroup || "—",
              city: dbDonor.city || "—",
              totalDonations: liveTotal,
              missedAppointments: dbDonor.missedAppointments || 0,
              streakMonths: liveStreak,
              registrationDate: dbDonor.registrationDate || dbDonor.createdAt || "",
              donorId: dbDonor.donorId || loggedInUser.userId || ""
            });

            if (Array.isArray(profileData.transfusions)) {
              setTransfusions(profileData.transfusions);
            }

            const donorId = dbDonor.donorId || loggedInUser.userId;
            if (donorId) {
              // Fetch genuine appointments
              try {
                const aptRes = await fetch(`/api/appointments?donorId=${encodeURIComponent(donorId)}`, { cache: "no-store" });
                if (generation !== loadGeneration.current) return;
                if (aptRes.ok) {
                  const apts = await aptRes.json();
                  if (Array.isArray(apts) && apts.length > 0) {
                    const soonest = apts.sort((a: any, b: any) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime())[0];
                    if (soonest) {
                      setAppointment(soonest);
                    }
                  }
                }
              } catch {}

              // Fetch genuine notifications
              try {
                const notifRes = await fetch(`/api/notifications?userId=${encodeURIComponent(donorId)}`, { cache: "no-store" });
                if (generation !== loadGeneration.current) return;
                if (notifRes.ok) {
                  const notifData = await notifRes.json();
                  if (notifData.success && Array.isArray(notifData.notifications)) {
                    setNotifications(notifData.notifications);
                  }
                }
              } catch {}
            }
          }
        }
      } catch (err) {
        console.error("Failed to load live donor dashboard data:", err);
      }
    }
    loadData();
    const onPageShow = () => { void loadData(); };
    window.addEventListener("pageshow", onPageShow);
    return () => { loadGeneration.current += 1; window.removeEventListener("pageshow", onPageShow); };
  }, []);

  const HEADERS: Record<Panel, { sub: string; title: string }> = {
    home:      { sub: "Your Raksha AI donor home base",  title: "My Dashboard" },
    impact:    { sub: "Every donation â€” documented",      title: "My Impact" },
    circle:    { sub: "The people your blood protects",   title: "My Patient Circle" },
    badges:    { sub: "Your donation journey",            title: "Badges & Milestones" },
    community: { sub: donor.city && donor.city !== "—" ? `Raksha Donors — ${donor.city}` : "Raksha Donors", title: "Community" },
  };

  return (
    <>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,600;0,700;1,600;1,700&family=DM+Sans:wght@300;400;500;600&family=JetBrains+Mono:wght@400;500&display=swap');
        *{box-sizing:border-box;margin:0;padding:0;}
        body{background:#0D0D0D;}
        @keyframes blink{0%,100%{opacity:1}50%{opacity:0.35}}
        ::-webkit-scrollbar{width:5px}
        ::-webkit-scrollbar-track{background:#0A1628}
        ::-webkit-scrollbar-thumb{background:#1e293b;border-radius:3px}
        @media(max-width:768px){
          .sidebar{display:none!important}
          .main{margin-left:0!important;padding-bottom:72px!important}
        }
        @media(min-width:769px){
          .tabs{display:none!important}
        }
      `}</style>

      <div style={{ display: "flex", minHeight: "100vh", background: "#0D0D0D" }}>
        {/* Sidebar */}
        <div className="sidebar">
          <Sidebar donor={donor} active={panel} go={setPanel} onSignOut={handleSignOut} />
        </div>

        {/* Mobile tabs */}
        <div className="tabs">
          <Tabs active={panel} go={setPanel} />
        </div>

        {/* Main */}
        <main className="main" style={{ marginLeft: 240, flex: 1, minHeight: "100vh", paddingBottom: 60 }}>
          <PHeader sub={HEADERS[panel].sub} title={HEADERS[panel].title} />
          <div style={{ padding: "0 36px" }}>
            <EmailVerificationBanner
              email={userEmail}
              emailVerified={emailVerified}
              onVerified={refreshVerificationStatus}
            />
          </div>
          {panel === "home"      && <PanelHome donor={donor} appointment={appointment} onConfirmAppointment={confirmAppointment} notifications={notifications} />}
          {panel === "impact"    && <PanelImpact donor={donor} transfusions={transfusions} />}
          {panel === "circle"    && <PanelCircle />}
          {panel === "badges"    && <PanelBadges />}
          {panel === "community" && <PanelCommunity />}
        </main>
      </div>
    </>
  );
}
