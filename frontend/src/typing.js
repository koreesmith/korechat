import { useEffect, useState, useSyncExternalStore } from "react";

// Typing indicators (IRCv3 +typing). Received states live here, by window;
// the sending side is createTypingSender.

const ACTIVE_MS = 6000;    // "active" is believed for 6 seconds, as the spec suggests
const PAUSED_MS = 30000;   // "paused" lingers longer but is shown quieter by the page
const KEY = "kc_send_typing";

export function sendTypingEnabled() {
  try { return localStorage.getItem(KEY) !== "0"; } catch { return true; }
}
export function setSendTypingEnabled(on) {
  try { localStorage.setItem(KEY, on ? "1" : "0"); } catch { /* storage unavailable */ }
}

// ── Received ────────────────────────────────────────────────────────────────
const windows = new Map();   // key -> Map(lowercase nick -> { nick, until, paused })
const listeners = new Set();
const keyOf = (netId, target) => `${netId}::${(target || "").toLowerCase()}`;
let version = 0;
const bump = () => { version++; listeners.forEach(l => l()); };

export function setTyping(netId, target, nick, status, now = Date.now()) {
  if (!nick) return;
  const k = keyOf(netId, target);
  const w = windows.get(k) || windows.set(k, new Map()).get(k);
  const id = nick.toLowerCase();
  if (status === "done" || !["active", "paused"].includes(status)) {
    if (w.delete(id)) bump();
    return;
  }
  w.set(id, { nick, until: now + (status === "active" ? ACTIVE_MS : PAUSED_MS), paused: status === "paused" });
  bump();
}

export function clearTyping(netId, target, nick) { setTyping(netId, target, nick, "done"); }

// Who is typing in a window right now, oldest first, expired ones dropped.
export function typersIn(netId, target, now = Date.now()) {
  const w = windows.get(keyOf(netId, target));
  if (!w) return [];
  return [...w.values()].filter(t => t.until > now).map(t => t.nick);
}

export function typingText(nicks) {
  if (!nicks.length) return "";
  if (nicks.length === 1) return `${nicks[0]} is typing…`;
  if (nicks.length === 2) return `${nicks[0]} and ${nicks[1]} are typing…`;
  if (nicks.length === 3) return `${nicks[0]}, ${nicks[1]} and ${nicks[2]} are typing…`;
  return "Several people are typing…";
}

export function resetTyping() { windows.clear(); bump(); }

// The people typing in one window, kept current as states arrive and expire.
export function useTypers(netId, target) {
  useSyncExternalStore(cb => { listeners.add(cb); return () => listeners.delete(cb); }, () => version);
  const [, tick] = useState(0);
  const list = typersIn(netId, target);
  useEffect(() => {
    if (!list.length) return;
    const id = setTimeout(() => tick(n => n + 1), 1000);
    return () => clearTimeout(id);
  });
  return list;
}

// ── Sending ─────────────────────────────────────────────────────────────────
// Says "active" while someone types (at most once per 3 seconds), "paused"
// after 5 quiet seconds, and "done" when the box is emptied or sent.
export function createTypingSender({ send, now = () => Date.now(), setT = setTimeout, clearT = clearTimeout }) {
  let lastActive = 0, state = "done", timer = null;
  const set = s => { if (s !== state || s === "active") send(s); state = s; };
  return {
    // Call on every change of the box with its text.
    input(text) {
      clearT(timer); timer = null;
      if (!text.trim() || text.startsWith("/")) { this.stop(); return; }
      if (state !== "active" || now() - lastActive >= 3000) { lastActive = now(); set("active"); }
      timer = setT(() => { if (state === "active") set("paused"); }, 5000);
    },
    // Call when the line is sent or the box is left.
    stop() {
      clearT(timer); timer = null;
      if (state !== "done") set("done");
    },
    state: () => state,
  };
}
