"use client";

import { useState, useEffect, useRef } from "react";
import { useLanguage, Language } from "@/context/LanguageContext";
import { endCurrentSession } from "@/lib/client-session";
import { StatsPanel } from "@/components/raksha/console/stats-panel";
import { DonorTable } from "@/components/raksha/console/donor-table";
import { BridgesPanel } from "@/components/raksha/console/bridges-panel";
import { InactivityPanel } from "@/components/raksha/console/inactivity-panel";
import { DemandPanel } from "@/components/raksha/console/demand-panel";
import { EmergencyPanel } from "@/components/raksha/console/emergency-panel";
import SLAEnforcement from "@/components/raksha/console/sla-page";
import ClinicalGuidelinesAssistant from "@/components/raksha/console/guidelines-assistant";
import KnowledgeBaseManager from "@/components/raksha/console/knowledge-base-manager";
import CoordinationDashboard from "@/components/raksha/console/coordination-dashboard";

type Tab = "overview" | "coordination" | "directory" | "bridges" | "emergency" | "inactivity" | "demand" | "sla" | "guidelines" | "knowledge-base";

const TABS: { id: Tab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "coordination", label: "Blood Requests & Outreach" },
  { id: "directory", label: "User Directory" },
  { id: "bridges", label: "Bridges" },
  { id: "emergency", label: "Eligible Donors" },
  { id: "inactivity", label: "Inactivity" },
  { id: "demand", label: "Demand Map" },
  { id: "sla", label: "SLA Enforcement" },
  { id: "guidelines", label: "Clinical Guidelines (RAG)" },
  { id: "knowledge-base", label: "Knowledge Base" },
];

function Logo() {
  return (
    <div className="flex items-center gap-2.5">
      <svg viewBox="0 0 48 56" fill="none" width={30} height={35} className="shrink-0">
        <path d="M24 2L44 11V30C44 43 24 54 24 54S4 43 4 30V11Z" fill="#8B1A2A" />
        <path d="M24 14C24 14 17 22.5 17 27C17 30.87 20.13 34 24 34C27.87 34 31 30.87 31 27C31 22.5 24 14 24 14Z" fill="white" opacity="0.95" />
        <path d="M16 39Q20 36 24 39Q28 42 32 39" stroke="#2CA8A0" strokeWidth="1.8" strokeLinecap="round" fill="none" />
      </svg>
      <div className="flex flex-col leading-none">
        <span className="font-display text-lg font-bold">
          <span className="text-raksha-white">Raksha</span>
          <span className="text-raksha-teal">AI</span>
        </span>
        <span className="font-sans text-[0.55rem] uppercase tracking-[0.1em] text-raksha-muted">
          Coordinator Console
        </span>
      </div>
    </div>
  );
}

export default function ConsolePage() {
  const { lang: language, setLang: setLanguage } = useLanguage();
  const [tab, setTab] = useState<Tab>("overview");
  const [consoleData, setConsoleData] = useState<any>(null);
  const [coordinatorUser, setCoordinatorUser] = useState<{
    userId?: string;
    name?: string;
    email?: string;
    role?: string;
    organizationId?: string | null;
    siteId?: string | null;
    isSynthetic?: boolean;
    isDemo?: boolean;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadGeneration = useRef(0);
  const activeRequest = useRef<AbortController | null>(null);

  const loadData = async () => {
    const generation = ++loadGeneration.current;
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    try {
      const res = await fetch("/api/console/data", { cache: "no-store", credentials: "same-origin", signal: controller.signal });
      if (generation !== loadGeneration.current) return;
      if (res.status === 401 || res.status === 403) { window.location.replace("/signin?accountType=coordinator"); return; }
      const json = await res.json();
      if (generation !== loadGeneration.current) return;
      if (json.success) {
        setConsoleData(json);
      } else {
        setConsoleData(null);
        setError(json.error || "Failed to load console data");
      }
    } catch (err: any) {
      if (generation !== loadGeneration.current || controller.signal.aborted) return;
      console.error("Failed loading console data:", err);
      setError(err.message || "Network error");
    } finally {
      if (generation === loadGeneration.current) setLoading(false);
    }
  };

  useEffect(() => {
    // Parse tab from URL query params on mount
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const queryTab = params.get("tab") as Tab;
      if (queryTab && TABS.some((t) => t.id === queryTab)) {
        setTab(queryTab);
      }
    }

    loadData();
    fetch("/api/auth/me", { cache: "no-store", credentials: "same-origin" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.authenticated && data.user) {
          setCoordinatorUser(data.user);
        }
      })
      .catch(() => {});
    // Poll data every 10 seconds for real-time console updates
    const interval = setInterval(loadData, 10000);
    return () => { clearInterval(interval); loadGeneration.current += 1; activeRequest.current?.abort(); };
  }, []);

  const handleTabChange = (newTab: Tab) => {
    setTab(newTab);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("tab", newTab);
      window.history.replaceState({}, "", url.toString());
    }
  };

  const handleSignOut = async () => {
    try {
      await endCurrentSession();
    } finally {
      window.location.replace("/signin?accountType=coordinator");
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-raksha-deep flex flex-col items-center justify-center gap-4 text-raksha-white">
        <span className="w-8 h-8 border-2 border-raksha-wine/30 border-t-raksha-teal rounded-full animate-spin" style={{ borderTopColor: "#2CA8A0" }} />
        <p className="font-mono text-sm text-raksha-muted">Connecting to Raksha Core Operations DB...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen bg-raksha-deep flex flex-col items-center justify-center gap-4 text-raksha-white p-4">
        <span className="text-4xl">⚠️</span>
        <h2 className="text-xl font-bold text-raksha-blood font-display">Database Sync Failure</h2>
        <p className="font-mono text-sm text-raksha-muted text-center max-w-md">{error}</p>
        <button onClick={() => { setLoading(true); loadData(); }} className="px-4 py-2 bg-raksha-blood hover:bg-raksha-crimson text-xs font-semibold uppercase tracking-wider text-raksha-white">
          Retry Sync
        </button>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-raksha-deep">
      {/* Header */}
      <header className="sticky top-0 z-40 border-b border-raksha-wine bg-raksha-navy">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3 sm:px-6 lg:px-8">
          <a href="/">
            <Logo />
          </a>
          <div className="flex flex-wrap items-center gap-3 sm:gap-4">
            {coordinatorUser && (
              <div className="hidden md:flex items-center gap-2 rounded border border-slate-700/80 bg-raksha-deep px-2.5 py-1 text-[11px] font-mono text-slate-200">
                <span className="font-semibold text-raksha-teal">
                  {coordinatorUser.name || coordinatorUser.userId || "Coordinator"}
                </span>
                <span className="text-slate-500">·</span>
                <span>
                  {coordinatorUser.organizationId || "ORG"} / {coordinatorUser.siteId || "SITE"}
                </span>
                {coordinatorUser.isSynthetic && (
                  <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-200">
                    Synthetic
                  </span>
                )}
              </div>
            )}
            {/* Language Selector */}
            <div className="flex items-center gap-2">
              <span className="text-xs text-raksha-muted">🌐</span>
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value as Language)}
                className="bg-raksha-deep text-raksha-white border border-raksha-wine/40 px-2 py-1 text-xs outline-none cursor-pointer"
                style={{ background: "#060C16", border: "1px solid rgba(139, 26, 42, 0.4)", borderRadius: "4px" }}
              >
                <option value="en">EN</option>
                <option value="hi">HI</option>
                <option value="te">TE</option>
                <option value="mr">MR</option>
                <option value="ta">TA</option>
                <option value="bn">BN</option>
                <option value="gu">GU</option>
                <option value="pa">PA</option>
                <option value="kn">KN</option>
              </select>
            </div>
            <a
              href="/"
              className="font-sans text-xs text-raksha-white/70 hover:text-raksha-teal"
            >
              Back to site
            </a>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="px-2.5 py-1 border border-raksha-crimson/60 text-[11px] font-semibold uppercase tracking-wider text-raksha-crimson hover:bg-raksha-crimson hover:text-white transition-colors cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        {/* Title */}
        <div className="mb-6 flex flex-wrap justify-between items-end gap-4 border-b border-raksha-wine/20 pb-4">
          <div>
            <span className="font-sans text-[0.68rem] uppercase tracking-[0.18em] text-raksha-crimson">
              Blood Bridge Coordination
            </span>
            <h1 className="mt-1 text-balance font-display text-3xl font-bold text-raksha-white">
              Operations Console
            </h1>
            <p className="mt-1 font-sans text-sm text-raksha-muted">
              Live data across donors, patients, bridges, and outreach.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {tab !== "coordination" && (
              <button
                type="button"
                onClick={() => handleTabChange("coordination")}
                className="px-4 py-2 bg-[#2CA8A0] text-[#07111E] text-xs font-bold uppercase tracking-wider hover:opacity-90 cursor-pointer"
              >
                Open Blood Requests &amp; Outreach
              </button>
            )}
            <a
              href="/patient/search"
              className="px-4 py-2 border text-xs font-semibold uppercase tracking-wider transition-all"
              style={{ borderRadius: "0px", borderColor: "#2CA8A0", color: "#2CA8A0" }}
              onMouseEnter={e => { (e.currentTarget as HTMLAnchorElement).style.backgroundColor = "#2CA8A0"; (e.currentTarget as HTMLAnchorElement).style.color = "#FAF9F7"; }}
              onMouseLeave={e => { (e.currentTarget as HTMLAnchorElement).style.backgroundColor = "transparent"; (e.currentTarget as HTMLAnchorElement).style.color = "#2CA8A0"; }}
            >
              Search Patient Registry
            </a>
          </div>
        </div>

        {/* Tabs */}
        <div className="mb-6 flex flex-wrap gap-2 border-b border-muted">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => handleTabChange(t.id)}
              className={`-mb-px border-b-2 px-3 py-2.5 font-sans text-sm transition-colors ${
                tab === t.id
                  ? "border-raksha-blood text-raksha-white"
                  : "border-transparent text-raksha-muted hover:text-raksha-white/80"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Panels */}
        {tab === "overview" && (
          <StatsPanel 
            stats={consoleData?.stats} 
            stepFunctions={consoleData?.stepFunctions} 
            logActivity={consoleData?.logActivity} 
          />
        )}
        {tab === "coordination" && (
          <CoordinationDashboard />
        )}
        {tab === "directory" && (
          <DonorTable donors={consoleData?.donors} />
        )}
        {tab === "bridges" && (
          <BridgesPanel bridges={consoleData?.bridges} />
        )}
        {tab === "emergency" && (
          <EmergencyPanel eligibleDonors={consoleData?.eligibleDonors} />
        )}
        {tab === "inactivity" && (
          <InactivityPanel 
            inactiveUsers={consoleData?.inactiveUsers} 
            onRefresh={loadData} 
          />
        )}
        {tab === "demand" && (
          <DemandPanel demandCities={consoleData?.demandCities} />
        )}
        {tab === "sla" && (
          <SLAEnforcement 
            bloodRequests={consoleData?.bloodRequests} 
            onRefresh={loadData} 
          />
        )}
        {tab === "guidelines" && (
          <ClinicalGuidelinesAssistant />
        )}
        {tab === "knowledge-base" && (
          <KnowledgeBaseManager />
        )}
      </main>
    </div>
  );
}
