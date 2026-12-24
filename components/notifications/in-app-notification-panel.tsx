"use client";

import React from "react";
import { Bell, Check, CheckCheck, RefreshCw, AlertCircle, FileText } from "lucide-react";
import type { ClientInAppNotification } from "@/lib/notifications/use-in-app-notifications";

interface InAppNotificationPanelProps {
  title?: string;
  notifications: ClientInAppNotification[];
  unreadCount: number;
  loading?: boolean;
  pollError?: string | null;
  actionError?: string | null;
  lastSyncedAt?: string | null;
  markingId?: string | null;
  onRefresh: () => void;
  onMarkAsRead: (notificationId: string) => void;
  onMarkAllAsRead: () => void;
  onInspectNotification?: (notif: ClientInAppNotification) => void;
}

export function InAppNotificationPanel({
  title = "In-App Notifications",
  notifications,
  unreadCount,
  loading = false,
  pollError = null,
  actionError = null,
  lastSyncedAt = null,
  markingId = null,
  onRefresh,
  onMarkAsRead,
  onMarkAllAsRead,
  onInspectNotification,
}: InAppNotificationPanelProps) {
  return (
    <section
      aria-label={title}
      className="border border-slate-800 bg-[#0B1626] rounded-xl p-5 sm:p-6 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <div className="flex items-center gap-3">
          <div className="relative flex items-center justify-center w-8 h-8 rounded-lg bg-slate-900 border border-slate-700">
            <Bell className="w-4 h-4 text-[#2CA8A0]" />
            {unreadCount > 0 && (
              <span
                aria-label={`${unreadCount} unread notifications`}
                className="-top-1.5 -right-1.5 absolute min-w-[18px] h-[18px] px-1 rounded-full bg-[#C0152A] text-white text-[11px] font-bold flex items-center justify-center"
              >
                {unreadCount}
              </span>
            )}
          </div>
          <h3 className="text-base sm:text-lg font-bold text-white">{title}</h3>
          <span
            className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${
              unreadCount > 0
                ? "bg-[#C0152A] text-white"
                : "bg-slate-800 text-slate-300"
            }`}
          >
            {unreadCount} unread
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {lastSyncedAt && (
            <span className="text-xs font-mono text-slate-300">
              Auto-sync 5s · {new Date(lastSyncedAt).toLocaleTimeString()}
            </span>
          )}
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#07111E] text-xs font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            Sync
          </button>
          <button
            type="button"
            onClick={onMarkAllAsRead}
            disabled={unreadCount === 0 || markingId === "ALL"}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-teal-500/50 bg-teal-950/30 text-xs font-semibold text-teal-200 hover:bg-teal-950/50 disabled:opacity-40"
          >
            <CheckCheck className="w-3.5 h-3.5" />
            Mark All Read
          </button>
        </div>
      </div>

      {(pollError || actionError) && (
        <div
          role="alert"
          className="rounded-lg border border-amber-500/50 bg-amber-950/30 px-4 py-3 text-xs sm:text-sm text-amber-200 flex items-center justify-between gap-2"
        >
          <span className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-amber-400" />
            {actionError || pollError}
          </span>
          <button
            type="button"
            onClick={onRefresh}
            className="underline font-semibold shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {notifications.length === 0 ? (
        <p className="text-sm text-slate-300 py-3">
          No notifications yet. New updates appear automatically every 5 seconds while this page is visible.
        </p>
      ) : (
        <ul className="space-y-3 max-h-96 overflow-y-auto pr-1">
          {notifications.map((n) => (
            <li
              key={n.notificationId}
              className={`rounded-xl border p-4 transition ${
                n.isRead
                  ? "border-slate-800 bg-[#07111E] text-slate-300"
                  : "border-teal-500/60 border-l-4 border-l-[#2CA8A0] bg-[#091c24] text-white"
              }`}
            >
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                <div className="space-y-1.5 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {!n.isRead && (
                      <span
                        className="px-2 py-0.5 rounded bg-[#2CA8A0] text-[#07111E] text-[10px] font-bold uppercase tracking-wider shrink-0"
                        title="Unread"
                      >
                        New
                      </span>
                    )}
                    <span className="text-sm font-semibold text-white">{n.title}</span>
                    <span className="px-2 py-0.5 rounded bg-slate-800 text-[11px] font-mono text-slate-200 shrink-0">
                      {n.type}
                    </span>
                  </div>
                  <p className="text-sm text-slate-200 leading-relaxed">{n.message}</p>
                  <div className="text-xs font-mono text-slate-400 pt-0.5">
                    Request {n.requestId} · {new Date(n.createdAt).toLocaleString()}
                    {n.isRead && n.readAt ? ` · Read ${new Date(n.readAt).toLocaleTimeString()}` : ""}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0 self-start">
                  {onInspectNotification && n.type === "PRE_LAB_REPORT" && (
                    <button
                      type="button"
                      onClick={() => onInspectNotification(n)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#2CA8A0] text-[#07111E] text-xs font-semibold hover:opacity-90 whitespace-nowrap"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      Open Request
                    </button>
                  )}
                  {!n.isRead && (
                    <button
                      type="button"
                      onClick={() => onMarkAsRead(n.notificationId)}
                      disabled={markingId === n.notificationId}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-600 bg-slate-900 text-xs font-semibold text-slate-100 hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
                    >
                      <Check className="w-3.5 h-3.5" />
                      Mark Read
                    </button>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
