export const LIVE_DEMO_STATE_COLLECTION = "demo_runtime_state";
export const LIVE_DEMO_STATE_DOC_ID = "live_demo_session";

export function isLocalDemoEnvironment(): boolean {
  return (
    process.env.NODE_ENV !== "production" &&
    !process.env.VERCEL &&
    process.env.VERCEL_ENV !== "production" &&
    process.env.VERCEL_ENV !== "preview" &&
    process.env.ENABLE_DEMO_MODE === "true"
  );
}

/**
 * Checks MongoDB for an explicitly started live demo session (`--start`).
 * Fails closed (`false`) if the flag is absent, inactive, or the DB check fails.
 */
export async function isLiveDemoSessionActive(db: any): Promise<boolean> {
  if (!db || typeof db.collection !== "function") return false;
  try {
    const doc = await db
      .collection(LIVE_DEMO_STATE_COLLECTION)
      .findOne({ _id: LIVE_DEMO_STATE_DOC_ID });
    return Boolean(doc?.active === true);
  } catch {
    return false;
  }
}

export async function isDemoAccountAllowed(db: any): Promise<boolean> {
  if (isLocalDemoEnvironment()) return true;
  return isLiveDemoSessionActive(db);
}
