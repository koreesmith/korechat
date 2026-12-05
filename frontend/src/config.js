// ─── Config ───────────────────────────────────────────────────────────────────
export const WS_BASE  = (location.protocol === "https:" ? "wss:" : "ws:") + "//" + location.host;
export const API_BASE = location.protocol + "//" + location.host + "/api/v1";

// React hooks — must be available before any component is defined


// Safe Notification API wrapper — mobile Safari on HTTP throws SecurityError on access
export function getNotifPermission() {
  try { return (typeof Notification !== "undefined") ? Notification.permission : "unsupported"; }
  catch(e) { return "unsupported"; }
}
export function requestNotifPermission() {
  try {
    if (typeof Notification === "undefined") return Promise.resolve("unsupported");
    return Notification.requestPermission();
  } catch(e) { return Promise.resolve("unsupported"); }
}
