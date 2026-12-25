"use client";

import React, { useEffect, useState } from "react";
import { FlaskConical, LogOut, ShieldAlert } from "lucide-react";
import { LabWorkspace, type LabWorkspaceUser } from "@/components/lab/lab-workspace";
import { InAppNotificationPanel } from "@/components/notifications/in-app-notification-panel";
import { useInAppNotifications } from "@/lib/notifications/use-in-app-notifications";
import { endCurrentSession } from "@/lib/client-session";

export default function LabPortalPage() {
  const [user, setUser] = useState<LabWorkspaceUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [roleMismatch, setRoleMismatch] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/me", { cache: "no-store", credentials: "same-origin" })
      .then(async (res) => {
        if (!res.ok) return null;
        return res.json();
      })
      .then((data) => {
        if (cancelled) return;
        if (!(data?.authenticated ?? data?.success) || !data?.user) {
          window.location.replace("/signin?accountType=lab");
          return;
        }
        if (data.user.role !== "lab" && data.user.role !== "admin") {
          setRoleMismatch(data.user.role);
          setUser(data.user);
          setLoading(false);
          return;
        }
        setUser(data.user);
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) {
          window.location.replace("/signin?accountType=lab");
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const {
    notifications,
    unreadCount,
    loading: notificationsLoading,
    pollError,
    actionError,
    lastSyncedAt,
    markingId,
    refreshNow,
    markAsRead,
    markAllAsRead,
  } = useInAppNotifications({
    enabled: Boolean(user && (user.role === "lab" || user.role === "admin")),
    pollIntervalMs: 5000,
  });

  const handleSignOut = async () => {
    try {
      await endCurrentSession();
    } finally {
      window.location.replace("/signin?accountType=lab");
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#060C16] text-white flex flex-col items-center justify-center gap-3">
        <span className="w-8 h-8 border-2 border-[#8B1A2A]/30 border-t-[#2CA8A0] rounded-full animate-spin" />
        <p className="font-mono text-xs text-slate-300">Verifying Laboratory authorization...</p>
      </div>
    );
  }

  if (roleMismatch) {
    return (
      <div className="min-h-screen bg-[#060C16] text-white flex items-center justify-center p-6">
        <div className="max-w-md w-full border border-red-500/40 bg-[#0B1626] rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2 text-red-300">
            <ShieldAlert className="w-5 h-5" />
            <h1 className="text-lg font-bold">Laboratory Access Required</h1>
          </div>
          <p className="text-sm text-slate-300">
            You are currently signed in as role <strong>{roleMismatch}</strong>. Sign out and sign
            in with a Laboratory (`lab`) account to access <code>/lab</code>.
          </p>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="px-4 py-2 rounded bg-[#C0152A] text-white text-xs font-semibold uppercase tracking-wider cursor-pointer"
            >
              Sign Out &amp; Switch to Lab
            </button>
            <a
              href="/"
              className="px-4 py-2 rounded border border-slate-700 text-xs font-semibold text-slate-200"
            >
              Home
            </a>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#060C16] text-white">
      <header className="sticky top-0 z-40 border-b border-[#8B1A2A]/60 bg-[#0D1B2E]">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <a href="/" className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#2CA8A0]/40 bg-[#07111E] text-[#2CA8A0]">
                <FlaskConical className="h-5 w-5" />
              </div>
              <div>
                <div className="font-display text-lg font-bold leading-none">
                  <span className="text-white">Raksha</span>
                  <span className="text-[#2CA8A0]">AI</span>
                </div>
                <div className="text-[10px] uppercase tracking-[0.14em] text-slate-400">
                  Laboratory Portal
                </div>
              </div>
            </a>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {user && (
              <div className="hidden sm:flex items-center gap-2 rounded border border-slate-700 bg-[#060C16] px-2.5 py-1 text-[11px] font-mono text-slate-200">
                <span className="font-semibold text-[#2CA8A0]">{user.name || user.userId}</span>
                <span className="text-slate-500">·</span>
                <span>
                  {user.organizationId || "ORG"} / {user.siteId || "SITE"}
                </span>
                {user.isSynthetic && (
                  <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-200">
                    Synthetic
                  </span>
                )}
              </div>
            )}
            <a href="/" className="text-xs text-slate-300 hover:text-[#2CA8A0]">
              Home
            </a>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="inline-flex items-center gap-1.5 rounded border border-[#C0152A]/60 px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-red-300 hover:bg-[#C0152A] hover:text-white transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8 space-y-6">
        <div className="border-b border-slate-800 pb-4">
          <span className="text-[11px] uppercase tracking-[0.18em] text-[#2CA8A0] font-semibold">
            Scoped Hematology &amp; Pre-Lab Verification
          </span>
          <h1 className="mt-1 font-display text-2xl sm:text-3xl font-bold text-white">
            Laboratory Pre-Lab &amp; Crossmatch Portal
          </h1>
          <p className="mt-1 text-sm text-slate-300">
            Access accepted donors and collected units scoped to your assigned organization/site and
            deliver synthetic or laboratory pre-lab reports exclusively to the assigned coordinator.
          </p>
        </div>

        <LabWorkspace mode="platform" user={user} />

        <InAppNotificationPanel
          title="Laboratory Notifications"
          notifications={notifications}
          unreadCount={unreadCount}
          loading={notificationsLoading}
          pollError={pollError}
          actionError={actionError}
          lastSyncedAt={lastSyncedAt}
          markingId={markingId}
          onRefresh={refreshNow}
          onMarkAsRead={markAsRead}
          onMarkAllAsRead={markAllAsRead}
        />
      </main>
    </div>
  );
}
