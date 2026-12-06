"use client";

import React, { useState } from "react";
import Link from "next/link";
import {
  DEMO_ACCOUNTS,
  DEMO_CLIENT_ENABLED,
  DemoDisabledScreen,
} from "../../components/demo/demo-workspace-shell";

const ROLE_CARDS = [
  {
    ...DEMO_ACCOUNTS.coordinator,
    stage: "C1 Queue & Coordination",
    summary:
      "Inspect the blood request queue, verify organization/site scope, claim requests (C1), review matched donors, and close fulfilled requests.",
  },
  {
    ...DEMO_ACCOUNTS.blood_centre,
    stage: "C2 Screening & Donation",
    summary:
      "View assigned requests, inspect accepted donor readiness, record donor screening outcomes (C2), and log simulated blood unit donations.",
  },
  {
    ...DEMO_ACCOUNTS.lab,
    stage: "C3 Crossmatch & Authorization",
    summary:
      "Process simulated blood units awaiting lab verification, record crossmatch compatibility (C3), and authorize compatible units for release.",
  },
  {
    ...DEMO_ACCOUNTS.patient,
    stage: "C4 Longitudinal Timeline",
    summary:
      "View your own simulated blood request status, stage progress, and sanitized C4 longitudinal transfusion milestones with strict patient ownership isolation.",
  },
];

export default function DemoModePage() {
  const [walkthroughPassword, setWalkthroughPassword] = useState("");
  const [log, setLog] = useState<string[]>([]);
  const [running, setRunning] = useState(false);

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
          className="border border-amber-400/50 bg-amber-950/30 rounded-xl p-4"
        >
          <div className="text-xs font-bold uppercase tracking-widest text-amber-300">
            DEMO MODE — SIMULATED ACADEMIC DATA ONLY
          </div>
          <p className="text-sm text-amber-100 mt-1">
            All organizations, staff, patients, donors, and clinical units shown here are synthetic
            academic records (<code>ORG-DEMO-LOCAL</code> / <code>SITE-DEMO-01</code>) in local
            database <code>raksha_demo</code>. No real clinical data or live notifications are used.
          </p>
        </div>

        <header className="border border-teal-500/30 bg-[#0B1626] rounded-xl p-6">
          <div className="text-xs uppercase tracking-widest text-teal-300 font-semibold">
            RakshAI · Blood Intelligence & Care Coordination
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold mt-1">
            Multi-Role Academic Demonstration Hub
          </h1>
          <p className="text-sm text-slate-300 mt-2 max-w-3xl">
            Explore RakshAI&apos;s end-to-end C1–C4 clinical coordination workflow across four
            authenticated, role-isolated workspaces backed by local MongoDB{" "}
            <code>raksha_demo</code>.
          </p>
        </header>

        <section aria-label="Role-specific demo workspaces" className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {ROLE_CARDS.map((card) => (
            <article
              key={card.role}
              className="border border-slate-800 bg-[#0B1626] rounded-xl p-5 flex flex-col justify-between gap-4"
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-teal-300">
                    {card.stage}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-slate-800 text-[11px] font-mono text-slate-300">
                    {card.id}
                  </span>
                </div>
                <h2 className="text-lg font-bold text-white">{card.label} Workspace</h2>
                <p className="text-sm text-slate-300">{card.summary}</p>
                <div className="text-xs text-slate-400">
                  Account: <code>{card.email}</code>
                </div>
              </div>
              <Link
                href={card.href}
                className="inline-flex items-center justify-center px-4 py-2 rounded-lg bg-[#2CA8A0] text-[#07111E] font-semibold text-sm hover:opacity-90"
              >
                Enter {card.label} Workspace
              </Link>
            </article>
          ))}
        </section>

        <section className="border border-slate-800 bg-[#0B1626] rounded-xl p-5 space-y-2 text-xs text-slate-300">
          <h2 className="text-sm font-bold text-white">Demo Account Instructions</h2>
          <p>
            1. Seed local <code>raksha_demo</code> via{" "}
            <code>
              ENABLE_DEMO_MODE=true MONGODB_URI=mongodb://127.0.0.1:27017/raksha_demo node
              scripts/seed-demo.mjs
            </code>
            .
          </p>
          <p>
            2. Enter any role workspace above and sign in with its seeded email and the local{" "}
            <code>DEMO_ACCOUNT_PASSWORD</code> used during seeding (passwords are never embedded in
            client-side code).
          </p>
          <p>
            3. To switch roles during a demonstration, use the workspace&apos;s{" "}
            <strong>Sign Out</strong> transition and sign in as the next role.
          </p>
        </section>

        <section className="border border-teal-500/30 bg-[#0B1626] rounded-xl p-5 space-y-4">
          <div>
            <h2 className="text-lg font-bold">Guided C1–C4 Automated Walkthrough</h2>
            <p className="text-xs text-slate-300 mt-1">
              Optional single-click sequence that signs in sequentially across all four seeded demo
              accounts and executes C1 → C2 → C3 → C4 end-to-end.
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
