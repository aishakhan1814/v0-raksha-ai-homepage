"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import {
  AlertCircle,
  ArrowLeft,
  Award,
  Bell,
  Calendar,
  CheckCircle2,
  Droplets,
  Globe,
  LayoutDashboard,
  LogOut,
  MessageSquare,
  Users,
} from "lucide-react";
import { useLanguage, Language } from "@/context/LanguageContext";
import { clearPrivateClientState, endCurrentSession } from "@/lib/client-session";
import { EmailVerificationBanner } from "@/components/raksha/email-verification-banner";
import { useInAppNotifications } from "@/lib/notifications/use-in-app-notifications";
import { InAppNotificationPanel } from "@/components/notifications/in-app-notification-panel";
import { isLocalDemoClientEnabled } from "@/lib/demo/route-guard";

const DONOR_DEMO_NAV_ENABLED = isLocalDemoClientEnabled({
  nodeEnv: process.env.NODE_ENV,
  nextPublicDemoMode: process.env.NEXT_PUBLIC_DEMO_MODE,
  nextPublicVercelEnv: process.env.NEXT_PUBLIC_VERCEL_ENV,
});

// ─── TYPES ────────────────────────────────────────────────────────────────────
type Panel = "home" | "impact" | "circle" | "badges" | "community";

// ─── INITIAL EMPTY STATE ──────────────────────────────────────────────────────
const DEFAULT_DONOR: {
  name: string;
  bloodGroup: string;
  city: string;
  totalDonations: number | null;
  missedAppointments: number | null;
  streakMonths: number | null;
  registrationDate: string;
  donorId?: string;
  lastDonated?: string;
} = {
  name: "",
  bloodGroup: "—",
  city: "—",
  totalDonations: null,
  missedAppointments: null,
  streakMonths: null,
  registrationDate: "",
};

const NAV: { id: Panel; Icon: typeof LayoutDashboard; label: string }[] = [
  { id: "home", Icon: LayoutDashboard, label: "My Dashboard" },
  { id: "impact", Icon: Droplets, label: "My Impact" },
  { id: "circle", Icon: Users, label: "My Patient Circle" },
  { id: "badges", Icon: Award, label: "Badges & Milestones" },
  { id: "community", Icon: MessageSquare, label: "Community" },
];

// ─── HOOKS ────────────────────────────────────────────────────────────────────
function useCountdown(target: string) {
  const [d, setD] = useState({ days: 0, hours: 0, mins: 0, secs: 0 });
  useEffect(() => {
    const tick = () => {
      const ms = new Date(target).getTime() - Date.now();
      if (ms <= 0 || Number.isNaN(ms)) return;
      const s = Math.floor(ms / 1000);
      setD({
        days: Math.floor(s / 86400),
        hours: Math.floor((s % 86400) / 3600),
        mins: Math.floor((s % 3600) / 60),
        secs: s % 60,
      });
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [target]);
  return d;
}

// ─── SHIELD SVG ───────────────────────────────────────────────────────────────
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

// ─── SHARED STYLES ────────────────────────────────────────────────────────────
const F = {
  display: "'DM Sans',sans-serif",
  serif: "'Cormorant Garamond',serif",
  mono: "'JetBrains Mono',monospace",
};

// ─── SIDEBAR ──────────────────────────────────────────────────────────────────
function Sidebar({
  donor,
  active,
  go,
  onSignOut,
  unreadCount,
  showDemoHub,
}: {
  donor: typeof DEFAULT_DONOR;
  active: Panel;
  go: (p: Panel) => void;
  onSignOut: () => void;
  unreadCount: number;
  showDemoHub: boolean;
}) {
  const { lang: language, setLang: setLanguage } = useLanguage();
  const initial = donor.name ? donor.name.charAt(0).toUpperCase() : "D";

  return (
    <aside className="w-60 min-h-screen bg-[#0A1628] border-r border-slate-800 flex flex-col fixed top-0 left-0 bottom-0 z-40 overflow-y-auto">
      {/* Brand + Profile */}
      <div className="p-5 border-b border-slate-800 space-y-4">
        <a href={showDemoHub ? "/demo" : "/"} className="flex items-center gap-2.5 no-underline">
          <Shield size={34} />
          <div>
            <div className="flex items-baseline gap-1" style={{ fontFamily: F.serif }}>
              <span className="font-bold text-lg text-[#FAF9F7]">Raksha</span>
              <span className="font-bold text-lg text-[#2CA8A0]">AI</span>
            </div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-teal-300">
              Donor Portal
            </div>
          </div>
        </a>

        <div className="flex items-center gap-3">
          <div
            className="w-10 h-10 rounded-full flex items-center justify-center text-[#FAF9F7] font-bold text-sm border-2 border-[#C0152A] shrink-0"
            style={{
              background: "linear-gradient(135deg,#8B1A2A,#0A1628)",
              fontFamily: F.serif,
            }}
          >
            {initial}
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-white truncate">
              {donor.name || "Donor"}
            </div>
            <div className="flex items-center gap-2 mt-1">
              <span className="px-2 py-0.5 rounded bg-[#C0152A] text-white font-mono text-xs font-bold">
                {donor.bloodGroup}
              </span>
              <span className="font-mono text-[11px] text-slate-300">Role: donor</span>
            </div>
          </div>
        </div>
      </div>

      {/* Navigation */}
      <nav aria-label="Donor dashboard panels" className="flex-1 py-3">
        {NAV.map((n) => {
          const IconComponent = n.Icon;
          const isActive = active === n.id;
          return (
            <button
              key={n.id}
              type="button"
              onClick={() => go(n.id)}
              className={`w-full flex items-center justify-between gap-3 px-5 py-3 text-left border-l-[3px] transition ${
                isActive
                  ? "bg-rose-950/35 border-[#C0152A] text-white font-semibold"
                  : "border-transparent text-slate-300 hover:bg-slate-900/60 hover:text-white"
              }`}
            >
              <span className="flex items-center gap-3 min-w-0">
                <IconComponent
                  className={`w-4 h-4 shrink-0 ${isActive ? "text-[#2CA8A0]" : "text-slate-400"}`}
                />
                <span className="text-sm truncate">{n.label}</span>
              </span>
              {n.id === "home" && unreadCount > 0 && (
                <span
                  aria-label={`${unreadCount} unread notifications`}
                  className="px-2 py-0.5 rounded-full bg-[#C0152A] text-white font-mono text-xs font-bold shrink-0"
                >
                  {unreadCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Auto-sync status */}
      <div className="px-4 pb-3">
        <div className="bg-[#2CA8A0] text-[#07111E] px-3 py-2 rounded-lg flex items-center gap-2 text-xs font-bold tracking-wide">
          <span
            className="w-2 h-2 rounded-full bg-[#07111E] inline-block"
            style={{ animation: "blink 1.5s infinite" }}
          />
          <span>AUTO-SYNC POLLING: 5s</span>
        </div>
      </div>

      {/* Footer links + Language */}
      <div className="p-4 border-t border-slate-800 space-y-3">
        {showDemoHub && (
          <a
            href="/demo"
            className="flex items-center gap-2 text-sm font-semibold text-teal-300 hover:text-teal-200"
          >
            <ArrowLeft className="w-4 h-4 shrink-0" />
            <span>Demo Portals</span>
          </a>
        )}
        <a
          href="/"
          className="flex items-center gap-2 text-sm font-medium text-slate-300 hover:text-white"
        >
          <ArrowLeft className="w-4 h-4 shrink-0" />
          <span>Go to Homepage</span>
        </a>
        <button
          type="button"
          onClick={onSignOut}
          className="w-full flex items-center gap-2 px-3 py-2 rounded-lg border border-rose-500/50 bg-rose-950/30 text-sm font-semibold text-rose-200 hover:bg-rose-900/40"
        >
          <LogOut className="w-4 h-4 shrink-0" />
          <span>Sign Out</span>
        </button>

        <div className="border-t border-slate-800 pt-3 space-y-2">
          <label
            htmlFor="donor-language-select"
            className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-300"
          >
            <Globe className="w-3.5 h-3.5 text-[#2CA8A0]" />
            <span>Language</span>
          </label>
          <select
            id="donor-language-select"
            value={language}
            onChange={(e) => setLanguage(e.target.value as Language)}
            style={{ colorScheme: "dark" }}
            className="w-full rounded-lg border border-slate-700 bg-[#0D1B30] px-3 py-2 text-sm text-white outline-none focus-visible:ring-2 focus-visible:ring-[#2CA8A0] focus-visible:border-[#2CA8A0] disabled:opacity-50"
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
  );
}

// ─── MOBILE TABS ──────────────────────────────────────────────────────────────
function Tabs({ active, go }: { active: Panel; go: (p: Panel) => void }) {
  return (
    <div className="flex fixed bottom-0 left-0 right-0 bg-[#0A1628] border-t border-slate-800 z-50 py-2">
      {NAV.map((n) => {
        const IconComponent = n.Icon;
        const isActive = active === n.id;
        return (
          <button
            key={n.id}
            type="button"
            onClick={() => go(n.id)}
            className="flex-1 flex flex-col items-center gap-1 py-1 text-center"
          >
            <IconComponent className={`w-4 h-4 ${isActive ? "text-[#2CA8A0]" : "text-slate-400"}`} />
            <span className={`text-[11px] ${isActive ? "text-white font-semibold" : "text-slate-400"}`}>
              {n.label.split(" ")[0]}
            </span>
          </button>
        );
      })}
    </div>
  );
}

// ─── PANEL HEADER ─────────────────────────────────────────────────────────────
function PHeader({ sub, title }: { sub: string; title: string }) {
  return (
    <div className="px-4 sm:px-8 pt-6 pb-5 border-b border-slate-800 mb-6">
      <div className="text-xs font-bold uppercase tracking-widest text-rose-400 mb-1.5">
        {sub}
      </div>
      <h1
        className="text-2xl sm:text-3xl font-bold text-[#FAF9F7] tracking-tight"
        style={{ fontFamily: F.serif }}
      >
        {title}
      </h1>
    </div>
  );
}

function PanelHome({
  donor,
  appointment,
  onConfirmAppointment,
  notifications,
  unreadCount,
  notificationLoading,
  pollError,
  actionError,
  lastSyncedAt,
  markingId,
  onRefreshNotifications,
  onMarkAsRead,
  onMarkAllAsRead,
  outreachRequests,
  respondingRequestId,
  responseFeedback,
  onRespondOutreach,
}: {
  donor: any;
  appointment: any;
  onConfirmAppointment: () => void;
  notifications: any[];
  unreadCount: number;
  notificationLoading: boolean;
  pollError: string | null;
  actionError: string | null;
  lastSyncedAt: string | null;
  markingId: string | null;
  onRefreshNotifications: () => void;
  onMarkAsRead: (id: string) => void;
  onMarkAllAsRead: () => void;
  outreachRequests: any[];
  respondingRequestId: string | null;
  responseFeedback: { error?: string | null; notice?: string | null };
  onRespondOutreach: (requestId: string, response: "ACCEPTED" | "DECLINED") => void;
}) {
  const targetDate = appointment ? appointment.scheduledAt : "";
  const cd = useCountdown(targetDate);

  const pendingOutreach = outreachRequests.filter((r) => r.responseStatus === "PENDING");
  const pastOutreach = outreachRequests.filter((r) => r.responseStatus !== "PENDING");

  return (
    <div className="px-4 sm:px-8 space-y-6 pb-16">
      {/* Welcome Summary */}
      <section
        aria-label="Donor overview"
        className="rounded-xl border border-rose-900/70 p-6 sm:p-7 space-y-2"
        style={{ background: "linear-gradient(135deg,#0A1628,#0F1E35)" }}
      >
        <div className="text-xs font-bold uppercase tracking-widest text-rose-400">
          Donor Portal · Home Base
        </div>
        <h2
          className="text-2xl sm:text-3xl font-bold text-[#FAF9F7]"
          style={{ fontFamily: F.serif }}
        >
          Welcome back,{" "}
          <span className="italic text-[#F5ECD7]">
            {donor.name ? donor.name.split(" ")[0] : "Donor"}.
          </span>
        </h2>
        <p className="text-sm sm:text-base text-slate-200 leading-relaxed">
          {appointment
            ? `Next donation scheduled at ${appointment.hospitalName || "Hospital"} (${cd.days}d ${cd.hours}h remaining).`
            : pendingOutreach.length > 0
            ? `You have ${pendingOutreach.length} pending blood request invitation${pendingOutreach.length === 1 ? "" : "s"} in Action Required below.`
            : "No pending action right now. Listening automatically every 5 seconds for coordinator outreach."}
        </p>
      </section>

      {/* Action Required: Pending Outreach Invitations + Accept/Decline together */}
      <section
        id="donor-action-required"
        aria-labelledby="donor-action-required-heading"
        className={`rounded-xl border-2 p-5 sm:p-6 space-y-4 ${
          pendingOutreach.length > 0
            ? "border-[#2CA8A0] bg-[#0B1626]"
            : "border-slate-800 bg-[#0B1626]"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2.5">
            <AlertCircle
              className={`w-5 h-5 ${pendingOutreach.length > 0 ? "text-[#2CA8A0]" : "text-slate-400"}`}
            />
            <h3 id="donor-action-required-heading" className="text-base sm:text-lg font-bold text-white">
              Action required
            </h3>
          </div>
          <span
            className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${
              pendingOutreach.length > 0
                ? "bg-[#2CA8A0] text-[#07111E]"
                : "bg-slate-800 text-slate-300"
            }`}
          >
            {pendingOutreach.length} pending
          </span>
        </div>

        {responseFeedback.error && (
          <div
            role="alert"
            className="rounded-lg border border-rose-500/60 bg-rose-950/40 px-4 py-3 text-sm text-rose-200"
          >
            {responseFeedback.error}
          </div>
        )}
        {responseFeedback.notice && (
          <div
            role="status"
            className="rounded-lg border border-teal-500/60 bg-teal-950/40 px-4 py-3 text-sm text-teal-100"
          >
            {responseFeedback.notice}
          </div>
        )}

        {pendingOutreach.length === 0 ? (
          <p className="text-sm text-slate-300">
            No pending outreach invitations require your response. New requests appear here
            automatically every 5 seconds while this page is open.
          </p>
        ) : (
          <div className="space-y-4">
            {pendingOutreach.map((reqItem) => {
              const busyThis = respondingRequestId === reqItem.requestId;
              return (
                <article
                  key={reqItem.requestId}
                  className="rounded-xl border border-teal-500/50 bg-[#07111E] p-4 sm:p-5 space-y-4"
                >
                  <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm sm:text-base font-bold text-[#2CA8A0]">
                          {reqItem.requestId}
                        </span>
                        <span className="px-2.5 py-0.5 rounded bg-[#C0152A] text-white font-mono text-xs font-bold">
                          {reqItem.bloodGroup} · {reqItem.unitsRequired} unit
                          {reqItem.unitsRequired > 1 ? "s" : ""}
                        </span>
                        <span className="px-2.5 py-0.5 rounded bg-slate-800 text-amber-200 font-mono text-xs font-semibold">
                          {reqItem.urgency}
                        </span>
                        <span className="px-2.5 py-0.5 rounded bg-amber-500/20 text-amber-200 font-mono text-xs font-bold">
                          AWAITING YOUR RESPONSE
                        </span>
                      </div>
                      <div className="text-sm sm:text-base font-semibold text-white">
                        {reqItem.hospital} · {reqItem.city}
                      </div>
                      <div className="text-xs sm:text-sm font-mono text-slate-300">
                        {reqItem.distanceKm != null
                          ? `Distance: ${reqItem.distanceKm.toFixed(1)} km · `
                          : ""}
                        {reqItem.responseDeadline
                          ? `Respond by: ${new Date(reqItem.responseDeadline).toLocaleString()}`
                          : ""}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 shrink-0">
                      <button
                        type="button"
                        disabled={Boolean(respondingRequestId)}
                        onClick={() => onRespondOutreach(reqItem.requestId, "ACCEPTED")}
                        className="px-5 py-2.5 rounded-lg bg-[#2CA8A0] text-[#07111E] text-sm font-bold hover:opacity-90 disabled:opacity-50"
                      >
                        {busyThis ? "Submitting..." : "Accept Outreach"}
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(respondingRequestId)}
                        onClick={() => onRespondOutreach(reqItem.requestId, "DECLINED")}
                        className="px-5 py-2.5 rounded-lg border border-rose-500/70 bg-rose-950/20 text-rose-200 text-sm font-semibold hover:bg-rose-900/40 disabled:opacity-50"
                      >
                        Decline
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {[
          {
            label: "Total Donations",
            value: donor.totalDonations == null ? "Unavailable" : String(donor.totalDonations),
            valueClass: "text-[#C0152A]",
          },
          {
            label: "Unread Notifications",
            value: String(unreadCount),
            valueClass: unreadCount > 0 ? "text-teal-300" : "text-white",
          },
          {
            label: "Missed Appointments",
            value:
              donor.missedAppointments == null ? "Unavailable" : String(donor.missedAppointments),
            valueClass: "text-[#2CA8A0]",
          },
        ].map((s) => (
          <div
            key={s.label}
            className="rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-2"
          >
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              {s.label}
            </div>
            <div className={`font-mono text-2xl sm:text-3xl font-bold ${s.valueClass}`}>
              {s.value}
            </div>
          </div>
        ))}
      </div>

      {/* Scheduled Appointment Card */}
      {appointment && (
        <section
          id="donor-next-appointment"
          aria-label="Scheduled donation appointment"
          className="rounded-xl border border-rose-900 bg-[#111827] p-5 sm:p-6 space-y-4"
        >
          <div className="flex flex-wrap justify-between gap-4 items-start">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-rose-400">
                <Calendar className="w-4 h-4" />
                <span>Next Donation Appointment</span>
              </div>
              <div className="text-base sm:text-lg font-semibold text-white">
                {new Date(appointment.scheduledAt).toLocaleDateString("en-US", {
                  weekday: "long",
                  month: "long",
                  day: "numeric",
                })}{" "}
                ·{" "}
                {new Date(appointment.scheduledAt).toLocaleTimeString("en-US", {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </div>
              <div className="text-sm text-slate-300">
                {appointment.reportingLocation || appointment.hospitalName}
              </div>
            </div>

            <div className="flex gap-2">
              {[
                { v: cd.days, l: "days" },
                { v: cd.hours, l: "hrs" },
                { v: cd.mins, l: "min" },
                { v: cd.secs, l: "sec" },
              ].map((u) => (
                <div
                  key={u.l}
                  className="bg-[#0A1628] border border-slate-800 rounded-lg px-3 py-2 text-center min-w-[54px]"
                >
                  <div className="font-mono text-lg text-[#D4A847] leading-none">
                    {String(u.v).padStart(2, "0")}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1">{u.l}</div>
                </div>
              ))}
            </div>
          </div>

          {Array.isArray(appointment.preparationInstructions) &&
            appointment.preparationInstructions.length > 0 && (
              <div className="bg-[#0A1628] border border-slate-800 rounded-lg p-4 space-y-2">
                <div className="text-xs font-bold uppercase tracking-wider text-teal-300">
                  Hospital-Approved Preparation Instructions
                </div>
                <ul className="list-disc pl-5 text-sm text-slate-200 space-y-1">
                  {appointment.preparationInstructions.map((instr: string, idx: number) => (
                    <li key={idx}>{instr}</li>
                  ))}
                </ul>
              </div>
            )}

          <div>
            {appointment.donorConfirmed ? (
              <div className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#2CA8A0] text-[#07111E] text-sm font-bold">
                <CheckCircle2 className="w-4 h-4" />
                <span>Confirmed — See You There!</span>
              </div>
            ) : (
              <button
                type="button"
                onClick={onConfirmAppointment}
                className="px-5 py-2.5 rounded-lg bg-[#2CA8A0] text-[#07111E] text-sm font-bold hover:opacity-90"
              >
                Confirm I&apos;ll Be There
              </button>
            )}
          </div>
        </section>
      )}

      {/* Past / Responded Outreach & Appointment Details */}
      {pastOutreach.length > 0 && (
        <section
          aria-label="Responded outreach requests"
          className="rounded-xl border border-slate-800 bg-[#0B1626] p-5 sm:p-6 space-y-4"
        >
          <div className="text-xs font-bold uppercase tracking-wider text-slate-300">
            Responded Outreach Invitations ({pastOutreach.length})
          </div>
          <div className="space-y-3">
            {pastOutreach.map((reqItem) => {
              const isAccepted = reqItem.responseStatus === "ACCEPTED";
              const appt = reqItem.appointment;
              return (
                <article
                  key={reqItem.requestId}
                  className="rounded-xl border border-slate-800 bg-[#07111E] p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-bold text-[#2CA8A0]">
                          {reqItem.requestId}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-[#C0152A] text-white font-mono text-xs font-bold">
                          {reqItem.bloodGroup} · {reqItem.unitsRequired} unit
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded font-mono text-xs font-bold ${
                            isAccepted
                              ? "bg-teal-500/20 text-teal-200"
                              : "bg-rose-500/20 text-rose-200"
                          }`}
                        >
                          YOUR RESPONSE: {reqItem.responseStatus}
                        </span>
                      </div>
                      <div className="text-sm text-white font-medium">
                        {reqItem.hospital} · {reqItem.city}
                      </div>
                    </div>
                  </div>

                  {isAccepted && appt && (
                    <div className="pt-3 border-t border-slate-800 space-y-2 text-sm">
                      <div className="text-xs font-bold uppercase tracking-wider text-teal-300">
                        Appointment &amp; Hospital-Approved Preparation Instructions
                      </div>
                      <div className="text-slate-100">
                        <strong>Slot:</strong> {new Date(appt.scheduledAt).toLocaleString()} ·{" "}
                        <strong>Location:</strong> {appt.reportingLocation || appt.hospitalName}
                      </div>
                      {Array.isArray(appt.preparationInstructions) &&
                        appt.preparationInstructions.length > 0 && (
                          <ul className="list-disc pl-5 text-slate-300 text-xs sm:text-sm space-y-1">
                            {appt.preparationInstructions.map((instr: string, idx: number) => (
                              <li key={idx}>{instr}</li>
                            ))}
                          </ul>
                        )}
                      {appt.coordinatorNotes && (
                        <div className="text-xs text-slate-300">
                          Coordinator Note: {appt.coordinatorNotes}
                        </div>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </section>
      )}

      {/* Notification History (kept separate from Action required) */}
      <div id="donor-notification-center">
        <InAppNotificationPanel
          title="Notification History"
          notifications={notifications}
          unreadCount={unreadCount}
          loading={notificationLoading}
          pollError={pollError}
          actionError={actionError}
          lastSyncedAt={lastSyncedAt}
          markingId={markingId}
          onRefresh={onRefreshNotifications}
          onMarkAsRead={onMarkAsRead}
          onMarkAllAsRead={onMarkAllAsRead}
        />
      </div>

      {/* Retrospective assessment notice */}
      <div className="rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-1.5">
        <div className="text-xs font-bold uppercase tracking-wider text-rose-400">
          Retrospective Assessment
        </div>
        <p className="text-sm text-slate-300">
          Unavailable until measured donor activity fields are recorded. This assessment does not
          determine clinical eligibility.
        </p>
      </div>
    </div>
  );
}

// ─── PANEL 2 — IMPACT ─────────────────────────────────────────────────────────
function PanelImpact({ donor, transfusions }: { donor: any; transfusions: any[] }) {
  const measuredOutcomes = transfusions.filter(
    (t) =>
      t.hemoglobinAfter !== null &&
      t.hemoglobinAfter !== undefined &&
      t.hemoglobinAfter !== "" &&
      t.hemoglobinBefore !== null &&
      t.hemoglobinBefore !== undefined &&
      t.hemoglobinBefore !== "" &&
      Number.isFinite(Number(t.hemoglobinAfter)) &&
      Number.isFinite(Number(t.hemoglobinBefore))
  );
  const totalHb = measuredOutcomes.reduce(
    (sum, t) => sum + (Number(t.hemoglobinAfter) - Number(t.hemoglobinBefore)),
    0
  );

  return (
    <div className="px-4 sm:px-8 space-y-5 pb-16">
      <div
        className="rounded-xl border border-[#2CA8A0] p-6 sm:p-7"
        style={{ background: "linear-gradient(135deg,#0A1628,#0F1E35)" }}
      >
        <div className="text-xs font-bold uppercase tracking-widest text-rose-400 mb-2">
          Your Impact
        </div>
        <h2 className="text-2xl font-bold text-white mb-1" style={{ fontFamily: F.serif }}>
          Your blood has <span className="italic">traveled far.</span>
        </h2>
        <p className="text-sm text-slate-300">Only recorded donation outcomes are shown here.</p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {[
          {
            val: measuredOutcomes.length ? `${totalHb.toFixed(1)} g/dL` : "Unavailable",
            sub: "Recorded hemoglobin change across donations",
          },
          {
            val: donor.totalDonations == null ? "Unavailable" : String(donor.totalDonations),
            sub: "Recorded completed donations",
          },
          {
            val: donor.streakMonths == null ? "Unavailable" : `${donor.streakMonths}mo`,
            sub: "Recorded active streak",
          },
        ].map((s) => (
          <div key={s.sub} className="rounded-xl border border-slate-800 bg-[#111827] p-5">
            <div className="font-mono text-2xl font-bold text-[#2CA8A0] mb-2">{s.val}</div>
            <div className="text-xs sm:text-sm text-slate-300">{s.sub}</div>
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-4">
        <div className="text-xs font-bold uppercase tracking-wider text-rose-400">
          Donation History
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-800 text-xs uppercase tracking-wider text-slate-400">
                <th className="pb-3 pr-4">Date</th>
                <th className="pb-3 pr-4">Hb Before</th>
                <th className="pb-3 pr-4">Hb After</th>
                <th className="pb-3">Units</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {transfusions.length > 0 ? (
                transfusions.map((d, i) => (
                  <tr key={d.transfusionId || i}>
                    <td className="py-3 pr-4 text-white">
                      {new Date(d.date).toLocaleDateString("en-US", {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                      })}
                    </td>
                    <td className="py-3 pr-4 font-mono text-[#C0152A]">{d.hemoglobinBefore}</td>
                    <td className="py-3 pr-4 font-mono text-[#2CA8A0]">{d.hemoglobinAfter}</td>
                    <td className="py-3 font-mono text-slate-300">{d.units}u</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={4} className="py-6 text-center text-sm text-slate-400">
                    No donation records found. Once your first donation is complete, your medical
                    impact will be recorded here.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <p className="text-xs text-slate-400">
        Impact letters are unavailable because no connected generation or delivery service is
        configured.
      </p>
    </div>
  );
}

// ─── PANEL 3 — CIRCLE / BADGES / COMMUNITY ────────────────────────────────────
function PanelCircle() {
  return (
    <div className="px-4 sm:px-8 pb-16">
      <div className="rounded-xl border border-slate-800 bg-[#111827] p-8 text-center space-y-2">
        <div className="text-xs font-bold uppercase tracking-wider text-rose-400">
          My Patient Circle
        </div>
        <p className="text-sm text-slate-300">
          Patient assignments and compatibility results are unavailable until persisted coordinator
          assignments are connected.
        </p>
      </div>
    </div>
  );
}

function PanelBadges() {
  return (
    <div className="px-4 sm:px-8 pb-16">
      <div className="rounded-xl border border-slate-800 bg-[#111827] p-6 space-y-2">
        <div className="text-xs font-bold uppercase tracking-wider text-rose-400">
          Your Badge Collection
        </div>
        <p className="text-sm text-slate-300">
          Badge progress is unavailable until confirmed donation and assignment records are
          connected.
        </p>
      </div>
    </div>
  );
}

function PanelCommunity() {
  return (
    <div className="px-4 sm:px-8 pb-16">
      <div className="rounded-xl border border-slate-800 bg-[#111827] p-6 space-y-2">
        <div className="text-xs font-bold uppercase tracking-wider text-rose-400">Community</div>
        <p className="text-sm text-slate-300">
          Community posts, donation drives, and registrations are unavailable because no connected
          service provides these records.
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
  const [donor, setDonor] = useState<any>({ ...DEFAULT_DONOR });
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

  const [transfusions, setTransfusions] = useState<any[]>([]);
  const [outreachRequests, setOutreachRequests] = useState<any[]>([]);
  const [authenticatedDonorId, setAuthenticatedDonorId] = useState<string | null>(null);
  const [isDemoDonor, setIsDemoDonor] = useState(false);
  const [loadingConfirm, setLoadingConfirm] = useState(false);
  const [respondingRequestId, setRespondingRequestId] = useState<string | null>(null);
  const [responseFeedback, setResponseFeedback] = useState<{
    error?: string | null;
    notice?: string | null;
  }>({});

  const refreshDonorLiveState = useCallback(
    async (donorIdOverride?: string) => {
      const targetId = donorIdOverride || authenticatedDonorId;
      if (!targetId) return;
      try {
        const [aptRes, outreachRes] = await Promise.all([
          fetch(`/api/appointments?donorId=${encodeURIComponent(targetId)}`, {
            cache: "no-store",
          }),
          fetch("/api/donor/outreach", { cache: "no-store" }),
        ]);
        if (aptRes.ok) {
          const apts = await aptRes.json();
          if (Array.isArray(apts) && apts.length > 0) {
            const soonest = [...apts].sort(
              (a: any, b: any) =>
                new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime()
            )[0];
            if (soonest) setAppointment(soonest);
          } else if (Array.isArray(apts)) {
            setAppointment(null);
          }
        }
        if (outreachRes.ok) {
          const outreachData = await outreachRes.json();
          if (outreachData?.success && Array.isArray(outreachData.outreachRequests)) {
            setOutreachRequests(outreachData.outreachRequests);
          }
        }
      } catch {
        // Non-fatal: keep existing state during transient polling failures
      }
    },
    [authenticatedDonorId]
  );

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
    enabled: Boolean(authenticatedDonorId),
    pollIntervalMs: 5000,
    onPollSync: refreshDonorLiveState,
  });

  const handleSignOut = async () => {
    setAuthenticatedDonorId(null);
    setDonor(DEFAULT_DONOR);
    setAppointment(null);
    setTransfusions([]);
    setOutreachRequests([]);
    await endCurrentSession().catch(() => false);
    window.location.replace("/signin?accountType=donor");
  };

  const confirmAppointment = async () => {
    if (!appointment || loadingConfirm) return;
    setLoadingConfirm(true);
    try {
      const res = await fetch(`/api/appointments/${appointment.appointmentId}/confirm`, {
        method: "PUT",
      });
      if (res.ok) {
        setAppointment((prev: any) => ({
          ...prev,
          donorConfirmed: true,
          status: "confirmed",
        }));
        await refreshDonorLiveState();
      } else {
        const errData = await res.json().catch(() => ({}));
        setResponseFeedback({ error: errData?.error || "Failed to confirm appointment" });
      }
    } catch (err: any) {
      setResponseFeedback({ error: err?.message || "Failed to confirm appointment" });
    } finally {
      setLoadingConfirm(false);
    }
  };

  const handleRespondOutreach = async (
    requestId: string,
    response: "ACCEPTED" | "DECLINED"
  ) => {
    if (respondingRequestId) return;
    setRespondingRequestId(requestId);
    setResponseFeedback({});
    try {
      const res = await fetch(
        `/api/coordination/requests/${encodeURIComponent(requestId)}/respond`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            response,
            channel: "PORTAL",
            isSimulated: isDemoDonor,
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setResponseFeedback({
          error: data?.error || `Failed to submit response (HTTP ${res.status})`,
        });
        return;
      }
      setResponseFeedback({
        notice:
          response === "ACCEPTED"
            ? `Accepted blood request ${requestId}. Coordinator has been notified.`
            : `Declined blood request ${requestId}. Coordinator has been notified.`,
      });
      await Promise.all([refreshDonorLiveState(), refreshNotifications()]);
    } catch (err: any) {
      setResponseFeedback({
        error: err?.message || "Network error submitting response",
      });
    } finally {
      setRespondingRequestId(null);
    }
  };

  useEffect(() => {
    async function loadData() {
      const generation = ++loadGeneration.current;
      setAppointment(null);
      setTransfusions([]);
      setOutreachRequests([]);
      setAuthenticatedDonorId(null);
      setDonor(DEFAULT_DONOR);
      setUserEmail("");
      setEmailVerified(null);
      const meRes = await fetch("/api/auth/me", { cache: "no-store" });
      const meData = meRes.ok ? await meRes.json() : null;
      if (!meData?.success || meData.user?.role !== "donor") {
        clearPrivateClientState();
        window.location.replace("/signin?accountType=donor");
        return;
      }
      const loggedInUser = meData.user;
      setIsDemoDonor(Boolean(loggedInUser.isDemo));
      setUserEmail(typeof loggedInUser.email === "string" ? loggedInUser.email : "");
      setEmailVerified(
        typeof loggedInUser.emailVerified === "boolean" ? loggedInUser.emailVerified : null
      );
      try {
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
              donorId: dbDonor.donorId || loggedInUser.userId || "",
            });

            if (Array.isArray(profileData.transfusions)) {
              setTransfusions(profileData.transfusions);
            }

            const donorId = dbDonor.donorId || loggedInUser.userId;
            if (donorId) {
              setAuthenticatedDonorId(donorId);
              await refreshDonorLiveState(donorId);
            }
          }
        }
      } catch (err) {
        console.error("Failed to load live donor dashboard data:", err);
      }
    }
    loadData();
    const onPageShow = () => {
      void loadData();
    };
    window.addEventListener("pageshow", onPageShow);
    return () => {
      loadGeneration.current += 1;
      window.removeEventListener("pageshow", onPageShow);
    };
  }, []);

  const HEADERS: Record<Panel, { sub: string; title: string }> = {
    home: { sub: "Your Raksha AI donor home base", title: "My Dashboard" },
    impact: { sub: "Every donation — documented", title: "My Impact" },
    circle: { sub: "The people your blood protects", title: "My Patient Circle" },
    badges: { sub: "Your donation journey", title: "Badges & Milestones" },
    community: {
      sub:
        donor.city && donor.city !== "—"
          ? `Raksha Donors — ${donor.city}`
          : "Raksha Donors",
      title: "Community",
    },
  };

  return (
    <>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,600;0,700;1,600;1,700&family=DM+Sans:wght@300;400;500;600&family=JetBrains+Mono:wght@400;500&display=swap');
        html, body { background: #0D0D0D; color-scheme: dark; scrollbar-color: #1E3A4C #07111E; scrollbar-width: thin; }
        @keyframes blink { 0%,100%{opacity:1} 50%{opacity:0.35} }
        ::-webkit-scrollbar { width: 8px; height: 8px; }
        ::-webkit-scrollbar-track { background: #07111E; }
        ::-webkit-scrollbar-thumb { background: #1E3A4C; border-radius: 4px; border: 1px solid #0A1628; }
        ::-webkit-scrollbar-thumb:hover { background: #2CA8A0; }
        @media(max-width:768px) {
          .sidebar { display: none !important; }
          .main { margin-left: 0 !important; padding-bottom: 84px !important; }
        }
        @media(min-width:769px) {
          .tabs { display: none !important; }
        }
      `}</style>

      <div className="flex min-h-screen bg-[#0D0D0D] text-[#FAF9F7]">
        {/* Sidebar */}
        <div className="sidebar">
          <Sidebar
            donor={donor}
            active={panel}
            go={setPanel}
            onSignOut={handleSignOut}
            unreadCount={unreadCount}
            showDemoHub={isDemoDonor || DONOR_DEMO_NAV_ENABLED}
          />
        </div>

        {/* Mobile bottom tabs */}
        <div className="tabs">
          <Tabs active={panel} go={setPanel} />
        </div>

        {/* Main Content */}
        <main className="main flex-1 min-h-screen ml-60 pb-20">
          {/* Consistent Portal Identity, Notifications & Switcher Bar */}
          <div className="px-4 sm:px-8 py-3.5 border-b border-slate-800 bg-[#0A1628] flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="px-2.5 py-1 rounded-md bg-rose-950/60 border border-rose-500/50 text-rose-200 text-xs font-bold uppercase tracking-wider">
                Donor Portal
              </span>
              <span className="px-2.5 py-1 rounded-md bg-slate-900 border border-slate-700 text-slate-200 font-mono text-xs">
                Role: donor
              </span>
              <span className="text-sm text-slate-200">
                Signed in: <strong className="text-white">{donor.name || "Donor"}</strong>
                {donor.donorId ? ` (${donor.donorId})` : ""} · {donor.bloodGroup}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setPanel("home");
                  setTimeout(() => {
                    document
                      .getElementById("donor-notification-center")
                      ?.scrollIntoView({ behavior: "smooth", block: "start" });
                  }, 50);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold ${
                  unreadCount > 0
                    ? "border-[#C0152A] bg-rose-950/40 text-white"
                    : "border-slate-700 bg-slate-900 text-slate-200"
                }`}
              >
                <Bell className="w-3.5 h-3.5 text-[#2CA8A0]" />
                <span>Notifications ({unreadCount} unread)</span>
              </button>
              {(isDemoDonor || DONOR_DEMO_NAV_ENABLED) && (
                <a
                  href="/demo"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-teal-500/45 bg-teal-950/30 text-teal-200 text-xs font-semibold hover:bg-teal-950/50"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Demo Portals</span>
                </a>
              )}
              <button
                type="button"
                onClick={handleSignOut}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-500/50 text-rose-200 text-xs font-semibold hover:bg-rose-950/40"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>

          <PHeader sub={HEADERS[panel].sub} title={HEADERS[panel].title} />

          <div className="px-4 sm:px-8">
            <EmailVerificationBanner
              email={userEmail}
              emailVerified={emailVerified}
              onVerified={refreshVerificationStatus}
            />
          </div>

          {panel === "home" && (
            <PanelHome
              donor={donor}
              appointment={appointment}
              onConfirmAppointment={confirmAppointment}
              notifications={notifications}
              unreadCount={unreadCount}
              notificationLoading={notificationLoading}
              pollError={pollError}
              actionError={actionError}
              lastSyncedAt={lastSyncedAt}
              markingId={markingId}
              onRefreshNotifications={() => void refreshNotifications()}
              onMarkAsRead={(id) => void markAsRead(id)}
              onMarkAllAsRead={() => void markAllAsRead()}
              outreachRequests={outreachRequests}
              respondingRequestId={respondingRequestId}
              responseFeedback={responseFeedback}
              onRespondOutreach={(requestId, response) =>
                void handleRespondOutreach(requestId, response)
              }
            />
          )}
          {panel === "impact" && <PanelImpact donor={donor} transfusions={transfusions} />}
          {panel === "circle" && <PanelCircle />}
          {panel === "badges" && <PanelBadges />}
          {panel === "community" && <PanelCommunity />}
        </main>
      </div>
    </>
  );
}
