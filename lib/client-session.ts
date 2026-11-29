export const PRIVATE_STORAGE_KEYS = [
  "raksha_user", "raksha_token", "patientPhone", "patientName", "patientBloodGroup",
  "patientCity", "patientHospital", "patientAge", "patientHematologist", "patientId",
  "donorId", "donorName", "donorPhone", "raksha_admin_auth", "patient_registrations",
];

export function clearPrivateClientState() {
  if (typeof window === "undefined") return;
  for (const key of PRIVATE_STORAGE_KEYS) {
    localStorage.removeItem(key);
    sessionStorage.removeItem(key);
  }
  // Preserve public preferences such as raksha-lang; remove only account/session scoped values.
  for (const key of Object.keys(sessionStorage)) {
    if (/^(patient|donor|coordinator|raksha_private_)/i.test(key)) sessionStorage.removeItem(key);
  }
}

export function announceAccountChange() {
  if (typeof window === "undefined") return;
  const signal = `${Date.now()}-${crypto.randomUUID()}`;
  try { localStorage.setItem("raksha_session_signal", signal); } catch {}
  window.dispatchEvent(new CustomEvent("raksha:account-change", { detail: { signal } }));
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel("raksha-session");
    channel.postMessage({ signal });
    channel.close();
  }
}

export async function endCurrentSession() {
  let ok = false;
  clearPrivateClientState();
  window.dispatchEvent(new Event("raksha:session-ending"));
  try {
    const response = await fetch("/api/auth/signout", { method: "POST", cache: "no-store", credentials: "same-origin" });
    ok = response.ok;
  } finally {
    announceAccountChange();
  }
  return ok;
}
