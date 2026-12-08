// Browser push notifications: turning them on for this device, keeping the
// server's copy of the notification settings current, and turning them off.
// Pure helpers are exported separately so they can be tested without a browser.
import { API_BASE } from "./config.js";
import { buildPushPrefs, deviceLabel, unsupportedReason, urlBase64ToUint8Array } from "./pushPrefs.js";
export { parseOpenParam } from "./pushPrefs.js";

function env() {
  return {
    secure: typeof window !== "undefined" && window.isSecureContext,
    serviceWorker: typeof navigator !== "undefined" && "serviceWorker" in navigator,
    pushManager: typeof window !== "undefined" && "PushManager" in window,
    notification: typeof Notification !== "undefined",
    ios: typeof navigator !== "undefined" && /iPhone|iPad|iPod/.test(navigator.userAgent),
  };
}

const tz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { return ""; } };

async function json(r) { return r.json().catch(() => ({})); }

async function registration() {
  return (await navigator.serviceWorker.getRegistration()) || (await navigator.serviceWorker.register("/sw.js"));
}

// { supported, reason, permission, subscribed, endpoint, serverEnabled }
export async function pushStatus() {
  const reason = unsupportedReason(env());
  if (reason) return { supported: false, reason, permission: "default", subscribed: false, endpoint: "", serverEnabled: false };
  const cfg = await fetch(`${API_BASE}/push/config`, { credentials: "include" }).then(json).catch(() => ({}));
  if (!cfg.enabled) return { supported: false, reason: cfg.reason || "Push notifications are not set up on this server.", permission: Notification.permission, subscribed: false, endpoint: "", serverEnabled: false };
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  return { supported: true, reason: "", permission: Notification.permission, subscribed: !!sub, endpoint: sub?.endpoint || "", serverEnabled: true, key: cfg.public_key };
}

async function put(sub, prefs, includeText) {
  const j = sub.toJSON();
  const r = await fetch(`${API_BASE}/push/subscription`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, credentials: "include",
    body: JSON.stringify({ endpoint: j.endpoint, keys: j.keys, prefs, include_text: !!includeText, label: deviceLabel(navigator.userAgent) }),
  });
  if (!r.ok) throw new Error((await json(r)).error || "could not register this device");
}

// The person's notification settings on the server, so they follow them to
// another device. null when the server cannot be reached.
export async function loadRemotePrefs() {
  try {
    const r = await fetch(`${API_BASE}/notify-prefs`, { credentials: "include" });
    if (!r.ok) return null;
    return await json(r);
  } catch { return null; }
}

export async function saveRemotePrefs(notifPrefs, muted) {
  await fetch(`${API_BASE}/notify-prefs`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, credentials: "include",
    body: JSON.stringify({ prefs: buildPushPrefs(notifPrefs, muted, tz()) }),
  }).catch(() => {});
}

// Ask permission, subscribe this browser, and tell the server.
export async function enablePush(notifPrefs, muted, includeText) {
  const st = await pushStatus();
  if (!st.supported) throw new Error(st.reason);
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error(perm === "denied" ? "Notifications are blocked for this site. Allow them in the browser's site settings, then try again." : "Permission was not given.");
  const reg = await registration();
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(st.key) });
  try { await put(sub, buildPushPrefs(notifPrefs, muted, tz()), includeText); }
  catch (e) { await sub.unsubscribe().catch(() => {}); throw e; }
  return sub.endpoint;
}

// Tell the server this device's settings changed. Quiet when push is off here.
export async function syncPush(notifPrefs, muted, includeText) {
  if (unsupportedReason(env())) return;
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  if (!sub) return;
  await put(sub, buildPushPrefs(notifPrefs, muted, tz()), includeText).catch(() => {});
}

// Forget this device on the server and in the browser. Used when turning push
// off and when signing out; it never throws, so signing out always completes.
export async function disablePush() {
  try {
    if (unsupportedReason(env())) return;
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (!sub) return;
    await fetch(`${API_BASE}/push/subscription`, {
      method: "DELETE", headers: { "Content-Type": "application/json" }, credentials: "include",
      body: JSON.stringify({ endpoint: sub.endpoint }),
    }).catch(() => {});
    await sub.unsubscribe().catch(() => {});
  } catch { /* nothing more to do */ }
}

// { ok, error?, gone? }
export async function testPush() {
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  if (!sub) return { ok: false, error: "Push notifications are not on for this device." };
  const r = await fetch(`${API_BASE}/push/test`, {
    method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include", body: JSON.stringify({ endpoint: sub.endpoint }),
  });
  const j = await json(r);
  if (!r.ok) return { ok: false, error: j.error || "the test failed" };
  return j;
}
