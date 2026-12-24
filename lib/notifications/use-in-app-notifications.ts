"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export const DEFAULT_NOTIFICATION_POLL_MS = 5000;

export interface ClientInAppNotification {
  notificationId: string;
  userId: string;
  recipientRole: string;
  type: string;
  title: string;
  message: string;
  requestId: string;
  relatedEntityId?: string;
  metadata?: Record<string, any>;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface UseInAppNotificationsOptions {
  enabled?: boolean;
  pollIntervalMs?: number;
  onPollSync?: () => Promise<void> | void;
  onUnauthorized?: () => void;
}

export function useInAppNotifications(options: UseInAppNotificationsOptions = {}) {
  const {
    enabled = true,
    pollIntervalMs = DEFAULT_NOTIFICATION_POLL_MS,
    onPollSync,
    onUnauthorized,
  } = options;

  const [notifications, setNotifications] = useState<ClientInAppNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [pollError, setPollError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [markingId, setMarkingId] = useState<string | null>(null);

  const generationRef = useRef(0);
  const inFlightRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const onPollSyncRef = useRef(onPollSync);
  const onUnauthorizedRef = useRef(onUnauthorized);
  onPollSyncRef.current = onPollSync;
  onUnauthorizedRef.current = onUnauthorized;

  const fetchNotifications = useCallback(
    async (isBackground = false) => {
      if (!enabled) return;
      if (isBackground && typeof document !== "undefined" && document.visibilityState !== "visible") {
        return;
      }
      if (inFlightRef.current && isBackground) return;

      const gen = generationRef.current;
      inFlightRef.current = true;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      if (!isBackground) {
        setLoading(true);
      }

      try {
        const res = await fetch("/api/notifications", {
          cache: "no-store",
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (gen !== generationRef.current) return;

        if (res.status === 401 || res.status === 403) {
          setPollError("Session authentication required to load notifications.");
          onUnauthorizedRef.current?.();
          return;
        }

        const data = await res.json().catch(() => ({}));
        if (gen !== generationRef.current) return;

        if (!res.ok || !data?.success) {
          // Keep previously loaded notifications intact; show non-destructive sync error
          setPollError(data?.error || `Notification sync failed (HTTP ${res.status})`);
          return;
        }

        const list = Array.isArray(data.notifications) ? data.notifications : [];
        setNotifications(list);
        setUnreadCount(
          typeof data.unreadCount === "number"
            ? data.unreadCount
            : list.filter((n: ClientInAppNotification) => !n.isRead).length
        );
        setPollError(null);
        setLastSyncedAt(new Date().toISOString());

        if (onPollSyncRef.current) {
          await onPollSyncRef.current();
        }
      } catch (err: any) {
        if (controller.signal.aborted || gen !== generationRef.current) return;
        setPollError(err?.message || "Notification sync temporarily unavailable; retrying.");
      } finally {
        inFlightRef.current = false;
        if (!isBackground && gen === generationRef.current) {
          setLoading(false);
        }
      }
    },
    [enabled]
  );

  useEffect(() => {
    if (!enabled) {
      setNotifications([]);
      setUnreadCount(0);
      setPollError(null);
      return;
    }

    const gen = ++generationRef.current;
    void fetchNotifications(false);

    const intervalId = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        void fetchNotifications(true);
      }
    }, pollIntervalMs);

    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        void fetchNotifications(true);
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }

    return () => {
      if (gen === generationRef.current) {
        generationRef.current += 1;
      }
      clearInterval(intervalId);
      abortRef.current?.abort();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [enabled, pollIntervalMs, fetchNotifications]);

  const markAsRead = useCallback(async (notificationId: string) => {
    if (!notificationId) return false;
    setMarkingId(notificationId);
    setActionError(null);
    try {
      const res = await fetch(`/api/notifications/${encodeURIComponent(notificationId)}/read`, {
        method: "POST",
        credentials: "same-origin",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setActionError(data?.error || `Failed to mark notification read (HTTP ${res.status})`);
        return false;
      }
      setNotifications((prev) => {
        const next = prev.map((n) =>
          n.notificationId === notificationId
            ? { ...n, isRead: true, readAt: data.notification?.readAt || new Date().toISOString() }
            : n
        );
        setUnreadCount(next.filter((n) => !n.isRead).length);
        return next;
      });
      return true;
    } catch (err: any) {
      setActionError(err?.message || "Network error marking notification as read");
      return false;
    } finally {
      setMarkingId(null);
    }
  }, []);

  const markAllAsRead = useCallback(async () => {
    setMarkingId("ALL");
    setActionError(null);
    try {
      const res = await fetch("/api/notifications/read-all", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setActionError(data?.error || `Failed to mark all notifications read (HTTP ${res.status})`);
        return false;
      }
      const nowIso = new Date().toISOString();
      setNotifications((prev) =>
        prev.map((n) => (n.isRead ? n : { ...n, isRead: true, readAt: n.readAt || nowIso }))
      );
      setUnreadCount(0);
      return true;
    } catch (err: any) {
      setActionError(err?.message || "Network error marking notifications as read");
      return false;
    } finally {
      setMarkingId(null);
    }
  }, []);

  return {
    notifications,
    unreadCount,
    loading,
    pollError,
    actionError,
    lastSyncedAt,
    markingId,
    refreshNow: () => fetchNotifications(false),
    markAsRead,
    markAllAsRead,
    clearActionError: () => setActionError(null),
  };
}
