// Avatars other IRC users publish with IRCv3 metadata (the "avatar" key), kept
// per network. Only https URLs are accepted. Showing them is a privacy choice
// because loading one tells that host the reader's address, so there is a
// setting and it can be turned off.
import { useSyncExternalStore } from "react";

const byNet = new Map(); // netId -> Map(lowercase nick -> url)
let enabled = (() => { try { return localStorage.getItem("kc_external_avatars") !== "0"; } catch { return true; } })();
let version = 0;
const subs = new Set();
const bump = () => { version++; subs.forEach(f => f()); };

export function cleanAvatarURL(v) {
  v = String(v || "").replace("{size}", "128").trim();
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" || u.username || u.password || v.length > 2000) return "";
    return u.href;
  } catch { return ""; }
}

// Reads a METADATA line (or a 761 reply) for the avatar key. Returns
// { nick, url } (url "" when cleared), or null for any other line.
export function parseMetadataLine(line) {
  let s = line;
  if (s.startsWith("@")) { const i = s.indexOf(" "); if (i < 0) return null; s = s.slice(i + 1).trimStart(); }
  if (s.startsWith(":")) { const i = s.indexOf(" "); if (i < 0) return null; s = s.slice(i + 1).trimStart(); }
  const t = s.indexOf(" :");
  const head = (t < 0 ? s : s.slice(0, t)).split(/\s+/);
  const trailing = t < 0 ? null : s.slice(t + 2);
  let f;
  if (head[0].toUpperCase() === "METADATA") f = head.slice(1);
  else if (head[0] === "761" && head.length >= 3) f = head.slice(2);
  else return null;
  if (f.length < 2 || f[1].toLowerCase() !== "avatar") return null;
  if (f[0] === "*" || /^[#&]/.test(f[0])) return null;
  return { nick: f[0].toLowerCase(), url: trailing === null ? "" : cleanAvatarURL(trailing) };
}

export function setExternalAvatar(netId, nick, url) {
  if (!byNet.has(netId)) byNet.set(netId, new Map());
  const m = byNet.get(netId);
  const k = nick.toLowerCase();
  if ((m.get(k) || "") === (url || "")) return;
  if (url) m.set(k, url); else m.delete(k);
  bump();
}

// Merges a snapshot from the bouncer. A line that arrived while the request was
// in flight stays, and the snapshot wins where both have the same nick.
export function setNetworkAvatars(netId, map) {
  const m = new Map(byNet.get(netId) || []);
  for (const [n, u] of Object.entries(map || {})) { const c = cleanAvatarURL(u); if (c) m.set(n.toLowerCase(), c); }
  byNet.set(netId, m);
  bump();
}

export const externalAvatar = (netId, nick) => (enabled && netId && byNet.get(netId)?.get((nick || "").toLowerCase())) || "";
export const externalAvatarsEnabled = () => enabled;
export function setExternalAvatarsEnabled(v) {
  enabled = !!v;
  try { localStorage.setItem("kc_external_avatars", enabled ? "1" : "0"); } catch { /* storage unavailable */ }
  bump();
}

// Re-renders the caller when avatars change.
export function useAvatarVersion() {
  return useSyncExternalStore(f => { subs.add(f); return () => subs.delete(f); }, () => version);
}
