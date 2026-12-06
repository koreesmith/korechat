// Pure helpers for browser push, kept apart from push.js so they can be
// tested without a browser.

export function urlBase64ToUint8Array(b64) {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

// What the server needs to decide without the page: the notification settings
// and which windows are muted. Nothing else about the person.
export function buildPushPrefs(notifPrefs = {}, muted = {}, tz = "") {
  const clean = {};
  for (const [net, list] of Object.entries(muted || {})) {
    if (Array.isArray(list) && list.length) clean[net] = list.filter(x => typeof x === "string");
  }
  return {
    mentions: notifPrefs.mentions !== false,
    dms: notifPrefs.dms !== false,
    dndUntil: Number(notifPrefs.dndUntil) || 0,
    quiet: notifPrefs.quiet ? { enabled: !!notifPrefs.quiet.enabled, start: notifPrefs.quiet.start || "22:00", end: notifPrefs.quiet.end || "07:00" } : { enabled: false, start: "22:00", end: "07:00" },
    levels: notifPrefs.levels && typeof notifPrefs.levels === "object" ? notifPrefs.levels : {},
    muted: clean,
    tz: tz || "",
  };
}

// "Firefox on Linux": enough to tell devices apart, nothing more.
export function deviceLabel(ua = "") {
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /Android/.test(ua) ? "Android" : /iPhone|iPad|iPod/.test(ua) ? "iOS" : /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${browser} on ${os}` : browser;
}

// Why push cannot work in this browser, or "" when it can.
export function unsupportedReason(env) {
  if (!env.secure) return "Push notifications need KoreChat to be opened over https (or on localhost).";
  if (!env.serviceWorker) return "This browser does not support service workers.";
  if (!env.pushManager) return "This browser does not support push notifications." + (env.ios ? " On iPhone and iPad, add KoreChat to the Home Screen first." : "");
  if (!env.notification) return "This browser does not support notifications.";
  return "";
}

// "net\nwindow" from a notification click that had to open a new tab.
export function parseOpenParam(search) {
  const v = new URLSearchParams(search).get("open");
  if (!v) return null;
  const i = v.indexOf("\n");
  return i > 0 && i < v.length - 1 ? { net: v.slice(0, i), window: v.slice(i + 1) } : null;
}
