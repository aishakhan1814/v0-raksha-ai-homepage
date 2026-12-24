"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";

export type DemoRole = "coordinator" | "blood_centre" | "lab" | "patient";

export interface DemoSessionUser {
  id: string;
  userId: string;
  email: string;
  role: string;
  name: string;
  organizationId?: string;
  orgId?: string;
  siteId?: string;
  isDemo?: boolean;
}

export interface PrimaryDemoPortalCard {
  key: "donor" | "coordinator" | "lab";
  portalName: string;
  roleLabel: string;
  expectedRole: "donor" | "coordinator" | "lab";
  stageLabel: string;
  purpose: string;
  sampleAccountHint: string;
  openHref: string;
  signInHref: string;
  accent: "crimson" | "teal" | "cyan";
}

export const PRIMARY_DEMO_PORTALS: PrimaryDemoPortalCard[] = [
  {
    key: "donor",
    portalName: "Donor Portal",
    roleLabel: "Donor",
    expectedRole: "donor",
    stageLabel: "Outreach & Response",
    purpose:
      "Receive live blood outreach notifications (5s auto-sync), inspect hospital preparation details, accept or decline requests, and track notification read status.",
    sampleAccountHint: "Login-enabled demo donors (e.g. demo.donor101@demo.rakshai.local · DNR-DEMO-101)",
    openHref: "/dashboard/donor",
    signInHref: "/signin?accountType=donor",
    accent: "crimson",
  },
  {
    key: "coordinator",
    portalName: "Coordinator Portal",
    roleLabel: "Coordinator",
    expectedRole: "coordinator",
    stageLabel: "C1 Queue, Outreach & Review",
    purpose:
      "Claim blood requests (C1), inspect canonical top-5 matches, dispatch donor outreach, schedule appointments, and review read-only pre-lab PDF reports.",
    sampleAccountHint: "demo.coordinator@demo.rakshai.local · COORD-DEMO-01",
    openHref: "/demo/coordinator",
    signInHref: "/demo/coordinator",
    accent: "teal",
  },
  {
    key: "lab",
    portalName: "Lab Portal",
    roleLabel: "Lab",
    expectedRole: "lab",
    stageLabel: "Pre-Lab & C3 Authorization",
    purpose:
      "Submit pre-lab compatibility results & synthetic PDFs (notifying only the assigned coordinator) and manage C3 unit crossmatch & release.",
    sampleAccountHint: "demo.lab@demo.rakshai.local · LAB-DEMO-01",
    openHref: "/demo/lab",
    signInHref: "/demo/lab",
    accent: "cyan",
  },
];

export const DEMO_ACCOUNTS: Record<
  DemoRole,
  { role: DemoRole; label: string; portalName: string; email: string; id: string; href: string }
> = {
  coordinator: {
    role: "coordinator",
    label: "Coordinator",
    portalName: "Coordinator Portal",
    email: "demo.coordinator@demo.rakshai.local",
    id: "COORD-DEMO-01",
    href: "/demo/coordinator",
  },
  blood_centre: {
    role: "blood_centre",
    label: "Blood Centre",
    portalName: "Blood Centre Portal",
    email: "demo.bloodcentre@demo.rakshai.local",
    id: "BC-DEMO-01",
    href: "/demo/blood-centre",
  },
  lab: {
    role: "lab",
    label: "Lab",
    portalName: "Lab Portal",
    email: "demo.lab@demo.rakshai.local",
    id: "LAB-DEMO-01",
    href: "/demo/lab",
  },
  patient: {
    role: "patient",
    label: "Patient",
    portalName: "Patient Portal",
    email: "demo.patient@demo.rakshai.local",
    id: "PAT-DEMO-001",
    href: "/demo/patient",
  },
};

export const DEMO_CLIENT_ENABLED =
  process.env.NODE_ENV !== "production" &&
  process.env.NEXT_PUBLIC_DEMO_MODE === "true" &&
  process.env.NEXT_PUBLIC_VERCEL_ENV !== "production" &&
  process.env.NEXT_PUBLIC_VERCEL_ENV !== "preview";

export function DemoDisabledScreen() {
  return (
    <main className="min-h-screen bg-[#07111E] text-[#FAF9F7] flex items-center justify-center p-6">
      <div className="max-w-lg border border-amber-500/40 bg-[#0B1626] rounded-xl p-6">
        <div className="text-xs uppercase tracking-widest text-amber-300 font-bold mb-2">
          Demo Mode Disabled
        </div>
        <h1 className="text-xl font-bold mb-2">RakshAI Academic Demo Mode</h1>
        <p className="text-sm text-slate-300">
          Demo mode is strictly disabled in production, Vercel Preview, and whenever{" "}
          <code>NEXT_PUBLIC_DEMO_MODE=true</code> / <code>ENABLE_DEMO_MODE=true</code> are not set
          in an isolated local environment.
        </p>
      </div>
    </main>
  );
}

export function WorkflowProgressBar({ status }: { status?: string }) {
  const s = (status || "").toUpperCase();
  const c1Done = [
    "ACCEPTED_FULFILLED",
    "COMPLETED",
    "PARTIALLY_ACCEPTED",
    "AWAITING_RESPONSES",
    "CANDIDATE_REVIEW",
    "MATCHING",
  ].includes(s);
  const c2Done = s === "COMPLETED" || s === "ACCEPTED_FULFILLED";
  const c3Done = s === "COMPLETED";
  const stages = [
    { key: "C1", label: "C1 Queue & Claim", done: c1Done },
    { key: "C2", label: "C2 Screening & Donation", done: c2Done },
    { key: "C3", label: "C3 Crossmatch & Release", done: c3Done },
    { key: "C4", label: "C4 Patient Timeline", done: c3Done },
  ];

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
      {stages.map((st) => (
        <div
          key={st.key}
          className={`rounded-xl border px-4 py-3 text-xs space-y-0.5 ${
            st.done
              ? "border-teal-400/50 bg-teal-950/35 text-teal-100"
              : "border-slate-800 bg-[#07111E] text-slate-400"
          }`}
        >
          <div className="font-bold tracking-wider uppercase">{st.key}</div>
          <div className="text-slate-300 leading-snug">{st.label}</div>
        </div>
      ))}
    </div>
  );
}

interface DemoWorkspaceShellProps {
  requiredRole: DemoRole;
  title: string;
  subtitle: string;
  children: (user: DemoSessionUser) => React.ReactNode;
}

export function DemoWorkspaceShell({
  requiredRole,
  title,
  subtitle,
  children,
}: DemoWorkspaceShellProps) {
  const [user, setUser] = useState<DemoSessionUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [email, setEmail] = useState(DEMO_ACCOUNTS[requiredRole].email);
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const loadSession = useCallback(async () => {
    setLoading(true);
    setAuthError(null);
    try {
      const res = await fetch("/api/auth/me", { cache: "no-store", credentials: "same-origin" });
      if (!res.ok) {
        setUser(null);
        return;
      }
      const data = await res.json();
      setUser(data?.success && data?.user ? data.user : null);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (DEMO_CLIENT_ENABLED) {
      void loadSession();
    }
  }, [loadSession]);

  if (!DEMO_CLIENT_ENABLED) {
    return <DemoDisabledScreen />;
  }

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setAuthError(null);
    try {
      const res = await fetch("/api/auth/signin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          identifier: email.trim(),
          password,
          accountType: requiredRole,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setAuthError(data?.error || `Sign-in failed (HTTP ${res.status})`);
        return;
      }
      setPassword("");
      await loadSession();
    } catch (err: any) {
      setAuthError(err?.message || "Network error during sign-in");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignOut = async () => {
    setSubmitting(true);
    setAuthError(null);
    try {
      await fetch("/api/auth/signout", { method: "POST", credentials: "same-origin" });
      setUser(null);
    } finally {
      setSubmitting(false);
    }
  };

  const roleMeta = DEMO_ACCOUNTS[requiredRole];
  const primaryNavLinks = [
    {
      key: "donor",
      label: "Donor Portal",
      href: user?.role === "donor" ? "/dashboard/donor" : "/signin?accountType=donor",
      active: false,
    },
    {
      key: "coordinator",
      label: "Coordinator Portal",
      href: DEMO_ACCOUNTS.coordinator.href,
      active: requiredRole === "coordinator",
    },
    {
      key: "lab",
      label: "Lab Portal",
      href: DEMO_ACCOUNTS.lab.href,
      active: requiredRole === "lab",
    },
  ];
  const secondaryNavLinks = (["blood_centre", "patient"] as const).map((r) => ({
    key: r,
    label: DEMO_ACCOUNTS[r].label,
    href: DEMO_ACCOUNTS[r].href,
    active: requiredRole === r,
  }));

  return (
    <main className="min-h-screen bg-[#07111E] text-[#FAF9F7] p-4 sm:p-6">
      <div className="max-w-6xl mx-auto space-y-5">
        <div
          role="region"
          aria-label="Demo mode notice"
          className="border border-amber-400/50 bg-amber-950/30 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
        >
          <div>
            <div className="text-xs font-bold uppercase tracking-widest text-amber-300">
              DEMO MODE — SIMULATED ACADEMIC DATA ONLY
            </div>
            <p className="text-xs sm:text-sm text-amber-100 mt-1">
              Isolated local database <code>raksha_demo</code> (<code>ORG-DEMO-LOCAL</code> /{" "}
              <code>SITE-DEMO-01</code>). No real clinical data or live notifications are used.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Link
              href="/demo"
              className="px-3.5 py-2 rounded-lg border border-amber-300/60 bg-amber-900/30 text-xs sm:text-sm font-semibold text-amber-100 hover:bg-amber-900/50 text-center"
            >
              ← Demo Portals
            </Link>
            {user && (
              <button
                type="button"
                onClick={handleSignOut}
                disabled={submitting}
                className="px-3.5 py-2 rounded-lg border border-rose-400/60 bg-rose-950/40 text-xs sm:text-sm font-semibold text-rose-100 hover:bg-rose-900/50 disabled:opacity-50"
              >
                {submitting ? "Signing out..." : "Sign Out"}
              </button>
            )}
          </div>
        </div>

        <header className="border border-teal-500/30 bg-[#0B1626] rounded-xl p-5 space-y-4">
          <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2.5 py-1 rounded-md bg-teal-500/20 border border-teal-400/40 text-xs font-bold uppercase tracking-wider text-teal-200">
                  {roleMeta.portalName}
                </span>
                <span className="px-2.5 py-1 rounded-md bg-slate-800 border border-slate-700 text-xs font-mono text-slate-200">
                  Current Role: {user ? user.role : `${requiredRole} (sign in required)`}
                </span>
              </div>
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
                {title}
              </h1>
              <p className="text-sm text-slate-300 max-w-3xl leading-relaxed">{subtitle}</p>
            </div>

            <div className="flex flex-col items-start md:items-end gap-2 shrink-0">
              <nav aria-label="Demo role workspaces" className="flex flex-wrap gap-2">
                {primaryNavLinks.map((item) => (
                  <Link
                    key={item.key}
                    href={item.href}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${
                      item.active
                        ? "bg-[#2CA8A0] text-[#07111E] border-[#2CA8A0]"
                        : "bg-[#07111E] text-slate-200 border-slate-700 hover:border-teal-500/50"
                    }`}
                  >
                    {item.label}
                  </Link>
                ))}
              </nav>
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                <span>Other stages:</span>
                {secondaryNavLinks.map((item) => (
                  <Link
                    key={item.key}
                    href={item.href}
                    className={`px-2 py-0.5 rounded border transition ${
                      item.active
                        ? "bg-teal-900/50 text-teal-200 border-teal-500/50 font-semibold"
                        : "border-slate-800 text-slate-300 hover:border-slate-600"
                    }`}
                  >
                    {item.label}
                  </Link>
                ))}
              </div>
            </div>
          </div>
        </header>

        {loading ? (
          <div className="border border-slate-800 bg-[#0B1626] rounded-xl p-6 text-sm text-slate-300">
            Verifying authenticated demo session...
          </div>
        ) : user && user.isDemo !== true ? (
          <section className="border border-red-500/50 bg-red-950/30 rounded-xl p-6 space-y-4">
            <h2 className="text-lg font-bold text-red-200">
              Access Denied: Real Account Cannot Enter Demo Workspace
            </h2>
            <p className="text-sm text-red-100">
              You are currently signed in as a non-demo account (<code>{user.email}</code>, role{" "}
              <code>{user.role}</code>). Sign out before signing in with a seeded demo account.
            </p>
            <div className="flex flex-wrap gap-3">
              <button
                onClick={handleSignOut}
                disabled={submitting}
                className="px-4 py-2 rounded-lg bg-red-500 text-white text-sm font-semibold disabled:opacity-50"
              >
                {submitting ? "Signing out..." : "Sign Out Real Account"}
              </button>
              <Link
                href="/demo"
                className="px-4 py-2 rounded-lg border border-slate-600 text-sm font-semibold text-slate-200 hover:bg-slate-800"
              >
                ← Back to Demo Portals
              </Link>
            </div>
          </section>
        ) : user && user.role !== requiredRole ? (
          <section className="border border-amber-500/40 bg-[#0B1626] rounded-xl p-6 space-y-4">
            <div className="text-xs uppercase tracking-widest text-amber-300 font-bold">
              Role Switch Required · {roleMeta.portalName}
            </div>
            <h2 className="text-xl font-bold text-white">
              Signed in as {user.name} (Role: {user.role})
            </h2>
            <p className="text-sm text-slate-300 leading-relaxed">
              This portal is restricted to the <strong>{roleMeta.label}</strong> role (
              <code>{requiredRole}</code>). To switch cleanly using server-side authentication, sign
              out first and then sign in as <code>{roleMeta.email}</code>, or return to the Demo
              Portals chooser.
            </p>
            <div className="flex flex-wrap gap-3">
              <button
                onClick={handleSignOut}
                disabled={submitting}
                className="px-4 py-2.5 rounded-lg bg-amber-400 text-[#07111E] text-sm font-semibold hover:bg-amber-300 disabled:opacity-50"
              >
                {submitting ? "Signing out..." : `Sign Out & Switch to ${roleMeta.label}`}
              </button>
              <Link
                href="/demo"
                className="px-4 py-2.5 rounded-lg border border-slate-600 text-sm font-semibold text-slate-200 hover:bg-slate-800"
              >
                ← Back to Demo Portals
              </Link>
            </div>
          </section>
        ) : !user ? (
          <section className="border border-teal-500/30 bg-[#0B1626] rounded-xl p-6 max-w-xl space-y-4">
            <div>
              <h2 className="text-xl font-bold text-white">
                Sign in to {roleMeta.portalName}
              </h2>
              <p className="text-sm text-slate-300 mt-1">
                Uses real server-side authentication (<code>POST /api/auth/signin</code>) against{" "}
                <code>raksha_demo</code>. Enter the demo password configured for local seeding.
              </p>
            </div>
            {authError && (
              <div
                role="alert"
                className="rounded-lg border border-red-500/50 bg-red-950/40 px-3.5 py-2.5 text-sm text-red-200"
              >
                {authError}
              </div>
            )}
            <form onSubmit={handleSignIn} className="space-y-4">
              <div>
                <label className="block text-sm text-slate-200 font-medium mb-1.5" htmlFor="demo-email">
                  Seeded Demo Email ({roleMeta.id})
                </label>
                <input
                  id="demo-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#07111E] px-3.5 py-2.5 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-sm text-slate-200 font-medium mb-1.5" htmlFor="demo-password">
                  Demo Account Password
                </label>
                <input
                  id="demo-password"
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter local DEMO_ACCOUNT_PASSWORD"
                  className="w-full rounded-lg border border-slate-700 bg-[#07111E] px-3.5 py-2.5 text-sm text-white"
                />
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-5 py-2.5 rounded-lg bg-[#2CA8A0] text-[#07111E] font-semibold text-sm hover:opacity-90 disabled:opacity-50"
                >
                  {submitting ? "Signing in..." : `Sign In to ${roleMeta.portalName}`}
                </button>
                <Link
                  href="/demo"
                  className="px-4 py-2.5 rounded-lg border border-slate-700 text-sm font-medium text-slate-200 hover:bg-slate-800"
                >
                  ← Demo Portals
                </Link>
              </div>
            </form>
          </section>
        ) : (
          <div className="space-y-5">
            <div className="border border-slate-800 bg-[#0B1626] rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs sm:text-sm">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-slate-200">
                <span>
                  Portal: <strong className="text-teal-300">{roleMeta.portalName}</strong>
                </span>
                <span>
                  Signed in: <strong className="text-white">{user.name}</strong> (
                  <code>{user.userId}</code>)
                </span>
                <span>
                  Role: <code className="text-teal-300">{user.role}</code>
                </span>
                <span>
                  Scope:{" "}
                  <code className="text-teal-300">
                    {user.organizationId || user.orgId || "ORG-DEMO-LOCAL"} /{" "}
                    {user.siteId || "SITE-DEMO-01"}
                  </code>
                </span>
                <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-200 text-xs font-semibold">
                  SIMULATED DEMO SESSION
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
                <Link
                  href="/demo"
                  className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs font-semibold text-slate-200 hover:bg-slate-800"
                >
                  Demo Portals
                </Link>
                <button
                  onClick={handleSignOut}
                  disabled={submitting}
                  className="px-3 py-1.5 rounded-lg border border-rose-500/50 text-xs font-semibold text-rose-200 hover:bg-rose-950/40"
                >
                  Sign Out
                </button>
              </div>
            </div>
            {children(user)}
          </div>
        )}
      </div>
    </main>
  );
}
