export const PUBLIC_AUTH_ROUTES = [
  "/signin",
  "/register/donor",
  "/register/patient",
  "/forgot-password",
] as const;

export interface DemoClientEnvFlags {
  nodeEnv?: string;
  nextPublicDemoMode?: string;
  nextPublicVercelEnv?: string;
}

export function isLocalDemoClientEnabled(flags: DemoClientEnvFlags): boolean {
  return (
    flags.nodeEnv !== "production" &&
    flags.nextPublicDemoMode === "true" &&
    flags.nextPublicVercelEnv !== "production" &&
    flags.nextPublicVercelEnv !== "preview"
  );
}

export function isDemoRoutePath(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  return pathname === "/demo" || pathname.startsWith("/demo/");
}

export function isPublicAuthRoute(
  pathname: string | null | undefined,
  flags: DemoClientEnvFlags
): boolean {
  if (!pathname) return false;
  if ((PUBLIC_AUTH_ROUTES as readonly string[]).includes(pathname)) {
    return true;
  }
  if (isDemoRoutePath(pathname) && isLocalDemoClientEnabled(flags)) {
    return true;
  }
  return false;
}
