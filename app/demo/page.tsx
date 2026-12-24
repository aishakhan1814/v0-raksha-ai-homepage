"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  DEMO_ACCOUNTS,
  DEMO_CLIENT_ENABLED,
  DemoDisabledScreen,
  DemoSessionUser,
  PRIMARY_DEMO_PORTALS,
} from "../../components/demo/demo-workspace-shell";

const SECONDARY_STAGE_CARDS = [
  {
    ...DEMO_ACCOUNTS.blood_centre,
    stage: "C2 Screening & Donation",
    summary:
      "View assigned requests, inspect accepted donor readiness, record donor screening outcomes (C2), and log simulated blood unit donations.",
  },
  {
    ...DEMO_ACCOUNTS.patient,
    stage: "Blood Request & C4 Timeline",
    summary:
      "Create a new simulated blood request into the coordinator queue, view request progress, and inspect sanitized C4 transfusion milestones with strict ownership isolation.",
  },
];

function portalHrefForRole(role?: string): string {
  if (role === "donor") return "/dashboard/donor";
  if (role === "coordinator") return "/demo/coordinator";
  if (role === "lab") return "/demo/lab";
  if (role === "blood_centre") return "/demo/blood-centre";
  if (role === "patient") return "/demo/patient";
  return "/demo";
}

function portalNameForRole(role?: string): string {
  if (role === "donor") return "Donor Portal";
  if (role === "coordinator") return "Coordinator Portal";
  if (role === "lab") return "Lab Portal";
  if (role === "blood_centre") return "Blood Centre Portal";
  if (role === "patient") return "Patient Portal";
  return "Demo Portals";
}

export default function DemoModePage() {
  const [sessionUser, setSessionUser] = useState<DemoSessionUser | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [walkthroughPassword, setWalkthroughPassword] = useState("");
  const [log, setLog] = useState<string[]>([]);
  const [running, setRunning] = useState(false);

  const loadSession = useCallback(async () => {
    try {
      const res = await fetch("/api/auth/me", { cache: "no-store", credentials: "same-origin" });
      if (!res.ok) {
        setSessionUser(null);
        return;
      }
      const data = await res.json().catch(() => null);
      setSessionUser(data?.success && data?.user ? data.user : null);
    } catch {
      setSessionUser(null);
    }
  }, []);

  useEffect(() => {
    if (DEMO_CLIENT_ENABLED) {
      void loadSession();
    }
  }, [loadSession]);

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await fetch("/api/auth/signout", { method: "POST", credentials: "same-origin" });
      setSessionUser(null);
      window.dispatchEvent(new Event("raksha:account-change"));
    } finally {
      setSigningOut(false);
    }
  };

  const appendLog = (msg: string) =>
    setLog((prev) => [...prev, `[${new Date().toLocaleTimeString()}] ${msg}`]);

  if (!DEMO_CLIENT_ENABLED) {
    return <DemoDisabledScreen />;
  }

  const runDemoStep = async (label: string, fn: () => Promise<void>) => {
    setRunning(true);
    try {
      await fn();
      appendLog(`OK: ${label}`);
    } catch (err: any) {
      appendLog(`ERROR (${label}): ${err?.message || "Failed"}`);
    } finally {
      setRunning(false);
    }
  };

  const signInDemo = async (email: string, accountType: string, password: string) => {
    const res = await fetch("/api/auth/signin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ identifier: email, password, accountType }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) throw new Error(data.error || `Sign-in failed (${res.status})`);
    return data;
  };

  const postJson = async (url: string, body: unknown, stepLabel: string) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.success === false) {
      throw new Error(`${stepLabel} failed (${res.status}): ${data?.error || "Request failed"}`);
    }
    return data;
  };

  const runFullWalkthrough = (e: React.FormEvent) => {
    e.preventDefault();
    if (!walkthroughPassword) {
      appendLog("ERROR (Full C1-C4 Demo Walkthrough): Enter your local DEMO_ACCOUNT_PASSWORD first.");
      return;
    }
    void runDemoStep("Full C1-C4 Demo Walkthrough", async () => {
      const reqId = "REQ-DEMO-C1C4-001";
      const unitId = `UNIT-DEMO-SIM-${Date.now()}`;

      await signInDemo("demo.coordinator@demo.rakshai.local", "coordinator", walkthroughPassword);
      appendLog("Signed in as Demo Coordinator (ORG-DEMO-LOCAL / SITE-DEMO-01)");

      const prep = await postJson(
        "/api/demo/prepare-walkthrough",
        {},
        "Prepare demo walkthrough"
      );
      if (prep.reset) {
        appendLog(`Reset completed demo request ${reqId} to ACCEPTED_FULFILLED`);
      }

      await postJson(`/api/coordination/requests/${reqId}/assign`, {}, "C1 assign");
      appendLog(`C1: Coordinator claimed ${reqId}`);

      await signInDemo("demo.bloodcentre@demo.rakshai.local", "blood_centre", walkthroughPassword);
      await postJson(
        `/api/coordination/requests/${reqId}/screening`,
        { donorId: "DNR-DEMO-001", outcome: "PASSED" },
        "C2 screening"
      );
      appendLog("C2: Blood-centre recorded screening PASSED (DNR-DEMO-001)");

      await postJson(
        `/api/coordination/requests/${reqId}/donation`,
        {
          donorId: "DNR-DEMO-001",
          unitId,
          collectedUnits: 1,
          collectedAt: new Date(Date.now() - 60_000).toISOString(),
        },
        "C2 donation"
      );
      appendLog(`C2: Recorded simulated unit ${unitId}`);

      await signInDemo("demo.lab@demo.rakshai.local", "lab", walkthroughPassword);
      await postJson(
        `/api/coordination/requests/${reqId}/crossmatch`,
        { unitId, compatible: true, notes: "Simulated lab crossmatch" },
        "C3 crossmatch"
      );
      appendLog("C3: Lab recorded crossmatch COMPATIBLE");

      await postJson(
        `/api/coordination/requests/${reqId}/authorize-unit`,
        { unitId },
        "C3 authorize-unit"
      );
      appendLog("C3: Lab authorized simulated unit");

      await signInDemo("demo.coordinator@demo.rakshai.local", "coordinator", walkthroughPassword);
      await postJson(
        `/api/coordination/requests/${reqId}/complete`,
        { notes: "Simulated academic demo fulfillment" },
        "C3 complete"
      );
      appendLog("C3: Request transitioned to COMPLETED");

      await signInDemo("demo.patient@demo.rakshai.local", "patient", walkthroughPassword);
      const tlRes = await fetch("/api/patient/PAT-DEMO-001/timeline", {
        cache: "no-store",
        credentials: "same-origin",
      });
      const tlData = await tlRes.json();
      if (!tlRes.ok || !tlData.success) {
        throw new Error(`C4 timeline failed (${tlRes.status}): ${tlData?.error || "Request failed"}`);
      }
      appendLog(
        `C4: Patient timeline loaded (${tlData.requests?.[0]?.events?.length || 0} milestones)`
      );
    });
  };

  return (
    <main className="min-h-screen bg-[#07111E] text-[#FAF9F7] p-4 sm:p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <div
          role="region"
          aria-label="Demo mode notice"
          className="border border-amber-400/50 bg-amber-950/30 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
        >
          <div>
            <div className="text-xs font-bold uppercase tracking-widest text-amber-300">
              DEMO MODE — SIMULATED ACADEMIC DATA ONLY
            </div>
            <p className="text-sm text-amber-100 mt-1">
              All organizations, staff, patients, donors, and clinical units shown here are
              synthetic records (<code>ORG-DEMO-LOCAL</code> / <code>SITE-DEMO-01</code>) in local{" "}
              <code>raksha_demo</code>. No real clinical data or external notifications are used.
            </p>
          </div>
          <Link
            href="/"
            className="shrink-0 px-3.5 py-2 rounded-lg border border-amber-300/50 text-xs sm:text-sm font-semibold text-amber-100 hover:bg-amber-900/40 text-center"
          >
            ← Homepage
          </Link>
        </div>

        <header className="border border-teal-500/30 bg-[#0B1626] rounded-xl p-6 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <div>
              <div className="text-xs uppercase tracking-widest text-teal-300 font-semibold">
                RakshAI · Blood Intelligence & Care Coordination
              </div>
              <h1 className="text-2xl sm:text-3xl font-bold mt-1 text-white">Demo Portals</h1>
              <p className="text-sm text-slate-300 mt-2 max-w-3xl leading-relaxed">
                Choose one of the three interactive notification and coordination portals below. For
                simultaneous live 5-second notification updates without switching sessions, open each
                portal in a separate browser profile.
              </p>
            </div>
          </div>

          {sessionUser ? (
            <div className="border border-teal-500/40 bg-[#07111E] rounded-lg px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-sm">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-200">
                <span className="px-2 py-0.5 rounded bg-teal-500/20 text-teal-200 text-xs font-bold uppercase">
                  Active Session
                </span>
                <span>
                  Signed in as <strong className="text-white">{sessionUser.name}</strong> (
                  <code>{sessionUser.userId}</code>)
                </span>
                <span>
                  Role: <code className="text-teal-300">{sessionUser.role}</code>
                </span>
                <span>
                  Portal:{" "}
                  <strong className="text-teal-200">
                    {portalNameForRole(sessionUser.role)}
                  </strong>
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <Link
                  href={portalHrefForRole(sessionUser.role)}
                  className="px-3.5 py-1.5 rounded-lg bg-[#2CA8A0] text-[#07111E] text-xs sm:text-sm font-semibold hover:opacity-90"
                >
                  Open {portalNameForRole(sessionUser.role)}
                </Link>
                <button
                  type="button"
                  onClick={handleSignOut}
                  disabled={signingOut}
                  className="px-3.5 py-1.5 rounded-lg border border-rose-500/50 text-rose-200 text-xs sm:text-sm font-semibold hover:bg-rose-950/40 disabled:opacity-50"
                >
                  {signingOut ? "Signing out..." : "Sign Out"}
                </button>
              </div>
            </div>
          ) : (
            <div className="border border-slate-800 bg-[#07111E] rounded-lg px-4 py-2.5 text-xs sm:text-sm text-slate-300">
              No active session in this browser profile. Select <strong>Donor</strong>,{" "}
              <strong>Coordinator</strong>, or <strong>Lab</strong> below to sign in and open its
              portal.
            </div>
          )}
        </header>

        <section aria-label="Demo Portals" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold text-white">Choose a Portal</h2>
            <span className="text-xs text-slate-400">
              Strict server-side role isolation enforced per session
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {PRIMARY_DEMO_PORTALS.map((card) => {
              const isActiveRole = sessionUser?.role === card.expectedRole;
              const targetHref = isActiveRole ? card.openHref : card.signInHref;
              const buttonLabel = isActiveRole
                ? `Open ${card.roleLabel} Portal`
                : `Sign In as ${card.roleLabel}`;

              const accentStyles =
                card.accent === "crimson"
                  ? "border-rose-500/40 hover:border-rose-400/70"
                  : card.accent === "cyan"
                  ? "border-cyan-500/40 hover:border-cyan-400/70"
                  : "border-teal-500/40 hover:border-teal-400/70";

              const buttonStyles =
                card.accent === "crimson"
                  ? "bg-[#C0152A] text-white hover:bg-[#a61224]"
                  : "bg-[#2CA8A0] text-[#07111E] hover:opacity-90";

              return (
                <article
                  key={card.key}
                  className={`border ${accentStyles} bg-[#0B1626] rounded-xl p-5 flex flex-col justify-between gap-5 transition`}
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-teal-300">
                        {card.stageLabel}
                      </span>
                      {isActiveRole ? (
                        <span className="px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/40 text-[11px] font-bold text-emerald-200">
                          ACTIVE SESSION
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded bg-slate-800 text-[11px] font-mono text-slate-300">
                          Role: {card.expectedRole}
                        </span>
                      )}
                    </div>

                    <h3 className="text-xl font-bold text-white">{card.roleLabel}</h3>
                    <p className="text-sm text-slate-200 leading-relaxed">{card.purpose}</p>
                    <div className="rounded-lg bg-[#07111E] border border-slate-800 px-3 py-2 text-xs text-slate-300">
                      <div className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold mb-0.5">
                        Demo Account
                      </div>
                      <code className="break-all text-teal-200">{card.sampleAccountHint}</code>
                    </div>
                  </div>

                  <Link
                    href={targetHref}
                    className={`inline-flex items-center justify-center px-4 py-2.5 rounded-lg font-semibold text-sm transition ${buttonStyles}`}
                  >
                    {buttonLabel}
                  </Link>
                </article>
              );
            })}
          </div>
        </section>

        <section
          aria-label="Additional C2 and C4 Demo Workspaces"
          className="border border-slate-800 bg-[#0B1626] rounded-xl p-5 space-y-4"
        >
          <div>
            <h2 className="text-base font-bold text-white">
              Additional C2 &amp; C4 Stage Workspaces
            </h2>
            <p className="text-xs sm:text-sm text-slate-300 mt-1">
              Supporting clinical blood-collection (C2) and patient timeline (C4) workspaces plus
              the scripted end-to-end walkthrough.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {SECONDARY_STAGE_CARDS.map((card) => (
              <article
                key={card.role}
                className="border border-slate-800 bg-[#07111E] rounded-xl p-4 flex flex-col justify-between gap-3"
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-teal-300">
                      {card.stage}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-slate-800 text-[11px] font-mono text-slate-300">
                      {card.id}
                    </span>
                  </div>
                  <h3 className="text-base font-bold text-white">{card.portalName}</h3>
                  <p className="text-xs sm:text-sm text-slate-300">{card.summary}</p>
                  <div className="text-xs text-slate-400">
                    Account: <code>{card.email}</code>
                  </div>
                </div>
                <Link
                  href={card.href}
                  className="inline-flex items-center justify-center px-3.5 py-2 rounded-lg border border-teal-500/40 text-teal-200 font-semibold text-xs sm:text-sm hover:bg-teal-950/40"
                >
                  Open {card.label} Portal
                </Link>
              </article>
            ))}
          </div>
        </section>

        <section className="border border-slate-800 bg-[#0B1626] rounded-xl p-5 space-y-2 text-xs sm:text-sm text-slate-300">
          <h2 className="text-sm font-bold text-white">Local Demo Sign-In Guide</h2>
          <p>
            1. Use the <strong>Donor</strong>, <strong>Coordinator</strong>, or <strong>Lab</strong>{" "}
            card above to sign in with that portal&apos;s seeded email and your local{" "}
            <code>DEMO_ACCOUNT_PASSWORD</code> (passwords are never stored in client code).
          </p>
          <p>
            2. To switch roles inside one browser, click <strong>Sign Out</strong> in the portal
            header and return to <strong>Demo Portals</strong>.
          </p>
        </section>

        <section className="border border-teal-500/30 bg-[#0B1626] rounded-xl p-5 space-y-4">
          <div>
            <h2 className="text-base font-bold text-white">Guided C1–C4 Automated Walkthrough</h2>
            <p className="text-xs sm:text-sm text-slate-300 mt-1">
              Optional single-click sequence that signs in sequentially across the seeded C1–C4
              demo accounts and executes C1 → C2 → C3 → C4 end-to-end.
            </p>
          </div>
          <form onSubmit={runFullWalkthrough} className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-end">
            <div className="flex-1 max-w-sm">
              <label className="block text-xs text-slate-300 mb-1" htmlFor="walkthrough-password">
                Local Demo Password
              </label>
              <input
                id="walkthrough-password"
                type="password"
                required
                value={walkthroughPassword}
                onChange={(e) => setWalkthroughPassword(e.target.value)}
                placeholder="Enter local DEMO_ACCOUNT_PASSWORD"
                className="w-full rounded-lg border border-slate-700 bg-[#07111E] px-3 py-2 text-sm text-white"
              />
            </div>
            <button
              type="submit"
              disabled={running}
              className="px-4 py-2 rounded-lg bg-[#2CA8A0] text-[#07111E] font-semibold text-sm disabled:opacity-50"
            >
              {running ? "Running Walkthrough..." : "Run C1–C4 Demo Walkthrough"}
            </button>
          </form>

          {log.length > 0 && (
            <pre className="p-3 rounded-lg bg-[#050C16] border border-slate-800 text-xs text-teal-200 overflow-x-auto">
              {log.join("\n")}
            </pre>
          )}
        </section>
      </div>
    </main>
  );
}
