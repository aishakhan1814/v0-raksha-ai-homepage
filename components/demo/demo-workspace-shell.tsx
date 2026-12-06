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

export const DEMO_ACCOUNTS: Record<
  DemoRole,
  { role: DemoRole; label: string; email: string; id: string; href: string }
> = {
  coordinator: {
    role: "coordinator",
    label: "Coordinator",
    email: "demo.coordinator@demo.rakshai.local",
    id: "COORD-DEMO-01",
    href: "/demo/coordinator",
  },
  blood_centre: {
    role: "blood_centre",
    label: "Blood Centre",
    email: "demo.bloodcentre@demo.rakshai.local",
    id: "BC-DEMO-01",
    href: "/demo/blood-centre",
  },
  lab: {
    role: "lab",
    label: "Laboratory",
    email: "demo.lab@demo.rakshai.local",
    id: "LAB-DEMO-01",
    href: "/demo/lab",
  },
  patient: {
    role: "patient",
    label: "Patient",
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
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
      {stages.map((st) => (
        <div
          key={st.key}
          className={`rounded-lg border px-3 py-2 text-xs ${
            st.done
              ? "border-teal-400/50 bg-teal-950/40 text-teal-200"
              : "border-slate-700 bg-slate-900/50 text-slate-400"
          }`}
        >
          <div className="font-bold">{st.key}</div>
          <div className="truncate">{st.label}</div>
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
          <Link
            href="/demo"
            className="shrink-0 px-3 py-1.5 rounded-lg border border-amber-300/40 text-xs font-semibold text-amber-100 hover:bg-amber-900/40 text-center"
          >
            Back to Demo Hub
          </Link>
        </div>

        <header className="border border-teal-500/30 bg-[#0B1626] rounded-xl p-5 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <div className="text-xs uppercase tracking-widest text-teal-300 font-semibold">
              RakshAI Academic Demo · {roleMeta.label} Workspace
            </div>
            <h1 className="text-xl sm:text-2xl font-bold mt-1">{title}</h1>
            <p className="text-sm text-slate-300 mt-1">{subtitle}</p>
          </div>

          <nav aria-label="Demo role workspaces" className="flex flex-wrap gap-2">
            {(Object.keys(DEMO_ACCOUNTS) as DemoRole[]).map((r) => {
              const item = DEMO_ACCOUNTS[r];
              const active = r === requiredRole;
              return (
                <Link
                  key={r}
                  href={item.href}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${
                    active
                      ? "bg-[#2CA8A0] text-[#07111E] border-[#2CA8A0]"
                      : "bg-[#07111E] text-slate-200 border-slate-700 hover:border-teal-500/50"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </header>

        {loading ? (
          <div className="border border-slate-800 bg-[#0B1626] rounded-xl p-6 text-sm text-slate-300">
            Verifying authenticated demo session...
          </div>
        ) : user && user.isDemo !== true ? (
          <section className="border border-red-500/50 bg-red-950/30 rounded-xl p-6 space-y-3">
            <h2 className="text-lg font-bold text-red-200">
              Access Denied: Real Account Cannot Enter Demo Workspace
            </h2>
            <p className="text-sm text-red-100">
              You are currently signed in as a non-demo account (<code>{user.email}</code>, role{" "}
              <code>{user.role}</code>). Sign out before signing in with a seeded demo account.
            </p>
            <button
              onClick={handleSignOut}
              disabled={submitting}
              className="px-4 py-2 rounded-lg bg-red-500 text-white text-sm font-semibold disabled:opacity-50"
            >
              {submitting ? "Signing out..." : "Sign Out Real Account"}
            </button>
          </section>
        ) : user && user.role !== requiredRole ? (
          <section className="border border-amber-500/40 bg-[#0B1626] rounded-xl p-6 space-y-4">
            <div className="text-xs uppercase tracking-widest text-amber-300 font-bold">
              Role Switch Required
            </div>
            <h2 className="text-lg font-bold">
              Signed in as {user.name} ({user.role})
            </h2>
            <p className="text-sm text-slate-300">
              This workspace is restricted to the <strong>{roleMeta.label}</strong> role (
              <code>{requiredRole}</code>). To switch roles cleanly using server-side authentication,
              sign out first and then sign in as <code>{roleMeta.email}</code>.
            </p>
            <button
              onClick={handleSignOut}
              disabled={submitting}
              className="px-4 py-2 rounded-lg bg-amber-400 text-[#07111E] text-sm font-semibold disabled:opacity-50"
            >
              {submitting ? "Signing out..." : `Sign Out & Switch to ${roleMeta.label}`}
            </button>
          </section>
        ) : !user ? (
          <section className="border border-teal-500/30 bg-[#0B1626] rounded-xl p-6 max-w-xl">
            <h2 className="text-lg font-bold mb-1">
              Sign in to {roleMeta.label} Demo Workspace
            </h2>
            <p className="text-xs text-slate-300 mb-4">
              Uses real server-side authentication (<code>POST /api/auth/signin</code>) against{" "}
              <code>raksha_demo</code>. Enter the demo password configured for{" "}
              <code>scripts/seed-demo.mjs</code>.
            </p>
            {authError && (
              <div
                role="alert"
                className="mb-4 rounded-lg border border-red-500/50 bg-red-950/40 px-3 py-2 text-xs text-red-200"
              >
                {authError}
              </div>
            )}
            <form onSubmit={handleSignIn} className="space-y-3">
              <div>
                <label className="block text-xs text-slate-300 mb-1" htmlFor="demo-email">
                  Seeded Demo Email ({roleMeta.id})
                </label>
                <input
                  id="demo-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#07111E] px-3 py-2 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1" htmlFor="demo-password">
                  Demo Account Password
                </label>
                <input
                  id="demo-password"
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter local DEMO_ACCOUNT_PASSWORD"
                  className="w-full rounded-lg border border-slate-700 bg-[#07111E] px-3 py-2 text-sm text-white"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-2 rounded-lg bg-[#2CA8A0] text-[#07111E] font-semibold text-sm disabled:opacity-50"
              >
                {submitting ? "Signing in..." : `Sign In as ${roleMeta.label}`}
              </button>
            </form>
          </section>
        ) : (
          <div className="space-y-5">
            <div className="border border-slate-800 bg-[#0B1626] rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-300">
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
                <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-200 font-semibold">
                  SIMULATED DEMO SESSION
                </span>
              </div>
              <button
                onClick={handleSignOut}
                disabled={submitting}
                className="self-start sm:self-auto px-3 py-1 rounded border border-slate-700 text-slate-200 hover:bg-slate-800"
              >
                Sign Out
              </button>
            </div>
            {children(user)}
          </div>
        )}
      </div>
    </main>
  );
}
