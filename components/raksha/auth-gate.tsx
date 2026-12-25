"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ShieldAlert, LogOut, LayoutDashboard } from "lucide-react";
import { clearPrivateClientState, endCurrentSession } from "../../lib/client-session";
import { isPublicAuthRoute } from "../../lib/demo/route-guard";

interface AuthGateProps {
  children: React.ReactNode;
}

const DEMO_CLIENT_FLAGS = {
  nodeEnv: process.env.NODE_ENV,
  nextPublicDemoMode: process.env.NEXT_PUBLIC_DEMO_MODE,
  nextPublicVercelEnv: process.env.NEXT_PUBLIC_VERCEL_ENV,
};

function dashboardForRole(role: string): string {
  if (role === "coordinator") return "/console";
  if (role === "lab") return "/lab";
  if (role === "donor") return "/dashboard/donor";
  if (role === "patient") return "/dashboard/patient";
  return "/signin";
}

function unauthenticatedSigninPath(pathname: string): string {
  if (pathname.startsWith("/dashboard/donor")) return "/signin?accountType=donor";
  if (pathname.startsWith("/dashboard/patient")) return "/signin?accountType=patient";
  if (pathname.startsWith("/console")) return "/signin?accountType=coordinator";
  if (pathname.startsWith("/lab")) return "/signin?accountType=lab";
  return "/signin";
}

export default function AuthGate({ children }: AuthGateProps) {
  const pathname = usePathname();
  const router = useRouter();
  
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<{ id: string; email: string; role: string; name: string } | null>(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const userRole = user?.role || null;
  const [isAuthorized, setIsAuthorized] = useState(true);
  const identityRef = useRef<string | null>(null);
  const checkGeneration = useRef(0);

  const checkSession = useCallback(async (forceBoundary = false) => {
    const generation = ++checkGeneration.current;
    try {
      const response = await fetch("/api/auth/me", { cache: "no-store", credentials: "same-origin" });
      const data = response.ok ? await response.json() : null;
      if (generation !== checkGeneration.current) return;
      const nextUser = data?.success ? data.user : null;
      const nextIdentity = nextUser ? `${nextUser.role}:${nextUser.id}` : null;
      if (forceBoundary || (identityRef.current !== null && identityRef.current !== nextIdentity)) {
        clearPrivateClientState();
        setIsAuthenticated(false);
        setUser(null);
        setLoading(true);
        if (!nextIdentity && !isPublicAuthRoute(pathname, DEMO_CLIENT_FLAGS)) {
          window.location.replace(unauthenticatedSigninPath(pathname));
          return;
        }
        if (nextIdentity && identityRef.current && nextIdentity !== identityRef.current) {
          const target = dashboardForRole(nextUser.role);
          if (pathname.startsWith("/dashboard/") || pathname.startsWith("/console") || pathname.startsWith("/lab")) {
            window.location.replace(target);
            return;
          }
        }
      }
      identityRef.current = nextIdentity;
      setUser(nextUser);
      setIsAuthenticated(Boolean(nextUser));
      if (!nextUser) clearPrivateClientState();
      if (!nextUser && !isPublicAuthRoute(pathname, DEMO_CLIENT_FLAGS)) {
        window.location.replace(unauthenticatedSigninPath(pathname));
        return;
      }
      if (nextUser) {
        let authorized = true;
        if (pathname.startsWith("/console")) authorized = nextUser.role === "coordinator";
        else if (pathname.startsWith("/admin")) authorized = nextUser.role === "coordinator";
        else if (pathname.startsWith("/lab")) authorized = nextUser.role === "lab";
        else if (pathname.startsWith("/patient/search")) authorized = ["coordinator", "patient"].includes(nextUser.role);
        else if (pathname.startsWith("/donor/profile")) authorized = nextUser.role === "coordinator";
        else if (pathname.startsWith("/dashboard/donor")) authorized = nextUser.role === "donor";
        else if (pathname.startsWith("/dashboard/patient")) authorized = nextUser.role === "patient";
        setIsAuthorized(authorized);
        if (!authorized && (pathname.startsWith("/console") || pathname.startsWith("/dashboard/") || pathname.startsWith("/lab"))) {
          const target = dashboardForRole(nextUser.role);
          window.location.replace(target);
          return;
        }
      } else {
        setIsAuthorized(true);
      }
      setLoading(false);
    } catch {
      if (generation !== checkGeneration.current) return;
      setUser(null);
      setIsAuthenticated(false);
      clearPrivateClientState();
      if (!isPublicAuthRoute(pathname, DEMO_CLIENT_FLAGS)) window.location.replace(unauthenticatedSigninPath(pathname));
      else setLoading(false);
    }
  }, [pathname]);

  useEffect(() => {
    setLoading(true);
    void checkSession();
    const accountChanged = () => {
      if (!isPublicAuthRoute(pathname, DEMO_CLIENT_FLAGS)) setLoading(true);
      void checkSession(true);
    };
    const sessionEnding = () => {
      checkGeneration.current += 1;
      clearPrivateClientState();
      setUser(null);
      setIsAuthenticated(false);
      if (!isPublicAuthRoute(pathname, DEMO_CLIENT_FLAGS)) setLoading(true);
    };
    const storageChanged = (event: StorageEvent) => { if (event.key === "raksha_session_signal") accountChanged(); };
    const onFocus = () => { void checkSession(); };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) { clearPrivateClientState(); window.location.reload(); }
      else { document.documentElement.style.visibility = ""; void checkSession(); }
    };
    const onPageHide = () => {
      checkGeneration.current += 1;
      clearPrivateClientState();
      document.documentElement.style.visibility = "hidden";
    };
    window.addEventListener("raksha:account-change", accountChanged);
    window.addEventListener("raksha:session-ending", sessionEnding);
    window.addEventListener("storage", storageChanged);
    window.addEventListener("focus", onFocus);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("pagehide", onPageHide);
    const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("raksha-session") : null;
    channel?.addEventListener("message", accountChanged);
    return () => {
      checkGeneration.current += 1;
      window.removeEventListener("raksha:account-change", accountChanged);
      window.removeEventListener("raksha:session-ending", sessionEnding);
      window.removeEventListener("storage", storageChanged);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("pagehide", onPageHide);
      channel?.close();
    };
  }, [checkSession]);

  // Handle Logout action
  const handleSignOut = async () => {
    setLoading(true);
    const ended = await endCurrentSession().catch(() => false);
    if (ended) window.location.replace("/signin");
    else { setLoading(false); window.alert("Sign out could not be confirmed. Please retry when the connection is restored."); }
  };

  // Resolve path to go to correct dashboard based on role
  const handleGoToDashboard = () => {
    if (userRole === "donor") {
      router.push("/dashboard/donor");
    } else if (userRole === "patient") {
      router.push("/dashboard/patient");
    } else if (userRole === "lab") {
      router.push("/lab");
    } else if (userRole === "coordinator" || userRole === "admin") {
      router.push("/console");
    } else {
      router.push("/");
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#060C16] text-[#FAF9F7] font-sans flex flex-col items-center justify-center gap-4">
        <span className="w-8 h-8 border-[3px] border-[#111827] border-t-[#9B2335] rounded-full inline-block animate-spin" />
        <div className="font-serif text-xl text-[#9CA3AF]">
          Authenticating secure connection...
        </div>
      </div>
    );
  }

  if (!isAuthorized && isAuthenticated) {
    /* Unauthorized warning screen overlay */
    return (
      <div style={styles.deniedOverlay}>
        <div style={styles.deniedCard}>
          <div style={styles.header}>
            <ShieldAlert size={36} style={{ color: "#C0152A" }} />
            <span style={styles.headerText}>SECURITY PROTOCOL ALERT</span>
          </div>

          <div style={styles.body}>
            <h1 style={styles.heading}>UNAUTHORIZED CLINICAL ACCESS</h1>
            <div style={styles.errorCode}>ERR_SECURITY_CLR_LEVEL_INSUFFICIENT</div>
            
            <p style={styles.message}>
              You do not possess the required clearance level to access this portal segment ({pathname}). This unauthorized attempt has been logged for safety auditing.
            </p>

            <div style={styles.userMeta}>
              <div>Authenticated Email: <strong style={{ color: "#FAF9F7" }}>{user?.email || ""}</strong></div>
              <div style={{ marginTop: "4px" }}>Assigned Role: <strong style={{ color: "#C0152A", textTransform: "uppercase" }}>{userRole}</strong></div>
            </div>

            <div style={styles.actions}>
              <button onClick={handleGoToDashboard} style={styles.btnDashboard}>
                <LayoutDashboard size={16} /> RETURN TO DASHBOARD
              </button>
              <button onClick={handleSignOut} style={styles.btnSignOut}>
                <LogOut size={16} /> SIGN OUT
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}

const styles: Record<string, React.CSSProperties> = {
  deniedOverlay: {
    position: "fixed",
    inset: 0,
    background: "#060C16",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "20px",
    zIndex: 9999,
    fontFamily: "'DM Sans', sans-serif",
  },
  deniedCard: {
    background: "#0A1628",
    border: "2px solid #8B1A2A",
    width: "100%",
    maxWidth: "500px",
    boxShadow: "0 20px 50px rgba(139, 26, 42, 0.25)",
  },
  header: {
    background: "rgba(192, 21, 42, 0.08)",
    borderBottom: "1px solid rgba(139, 26, 42, 0.3)",
    padding: "16px 24px",
    display: "flex",
    alignItems: "center",
    gap: "12px",
  },
  headerText: {
    fontFamily: "'JetBrains Mono', monospace",
    fontSize: "0.75rem",
    fontWeight: 700,
    letterSpacing: "0.15em",
    color: "#C0152A",
  },
  body: {
    padding: "28px",
    display: "flex",
    flexDirection: "column",
    gap: "20px",
  },
  heading: {
    fontFamily: "'Cormorant Garamond', serif",
    fontSize: "1.8rem",
    fontWeight: 700,
    color: "#FAF9F7",
    lineHeight: 1.1,
    margin: 0,
  },
  errorCode: {
    fontFamily: "'JetBrains Mono', monospace",
    fontSize: "0.7rem",
    color: "#C0152A",
    letterSpacing: "0.05em",
    background: "rgba(192, 21, 42, 0.1)",
    border: "1px solid rgba(192, 21, 42, 0.2)",
    padding: "6px 10px",
    alignSelf: "flex-start",
  },
  message: {
    fontSize: "0.88rem",
    color: "#9CA3AF",
    lineHeight: 1.6,
    margin: 0,
  },
  userMeta: {
    background: "rgba(3, 7, 18, 0.4)",
    border: "1px solid #1e293b",
    padding: "12px 16px",
    fontSize: "0.78rem",
    color: "#9CA3AF",
  },
  actions: {
    display: "flex",
    gap: "12px",
    marginTop: "8px",
  },
  btnDashboard: {
    flex: 1,
    background: "#9B2335",
    color: "#FAF9F7",
    border: "none",
    padding: "12px 16px",
    fontSize: "0.78rem",
    fontWeight: 600,
    letterSpacing: "0.05em",
    cursor: "pointer",
    borderRadius: "2px",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "8px",
    transition: "background 0.15s ease",
  },
  btnSignOut: {
    flex: 1,
    background: "transparent",
    color: "#9CA3AF",
    border: "1px solid #1e293b",
    padding: "12px 16px",
    fontSize: "0.78rem",
    fontWeight: 600,
    letterSpacing: "0.05em",
    cursor: "pointer",
    borderRadius: "2px",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "8px",
    transition: "all 0.15s ease",
  },
};
