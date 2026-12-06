// Profile cards: a WHOIS asked for by the card is collected into one record
// instead of being printed into a window.
import { useSyncExternalStore } from "react";

const waiting = new Set();   // keys with a card open and a WHOIS in flight
const entries = new Map();   // key -> { status: "loading" | "ok" | "none", info }
const timers = new Map();
const subs = new Set();
let version = 0;
const bump = () => { version++; subs.forEach(f => f()); };
const keyOf = (netId, nick) => `${netId}::${String(nick || "").toLowerCase()}`;

export const PROFILE_TIMEOUT_MS = 10000;

// Marks a WHOIS as wanted by a card. The caller sends the command.
export function startProfile(netId, nick) {
  const k = keyOf(netId, nick);
  waiting.add(k);
  entries.set(k, { status: "loading", info: null });
  clearTimeout(timers.get(k));
  timers.set(k, setTimeout(() => { if (waiting.has(k)) failProfile(netId, nick); }, PROFILE_TIMEOUT_MS));
  bump();
}

export const wantsProfile = (netId, nick) => waiting.has(keyOf(netId, nick));

function finish(netId, nick, entry) {
  const k = keyOf(netId, nick);
  waiting.delete(k);
  clearTimeout(timers.get(k));
  timers.delete(k);
  entries.set(k, entry);
  bump();
}
export const resolveProfile = (netId, nick, info) => finish(netId, nick, { status: "ok", info });
export const failProfile = (netId, nick) => finish(netId, nick, { status: "none", info: null });

export function useProfile(netId, nick) {
  useSyncExternalStore(f => { subs.add(f); return () => subs.delete(f); }, () => version);
  return entries.get(keyOf(netId, nick)) || { status: "loading", info: null };
}

// "Active just now", "Idle for 5 minutes", "Idle for 2 hours 10 minutes".
export function idleText(seconds) {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s < 0) return "";
  if (s < 60) return "Active just now";
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  const part = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const bits = d ? [part(d, "day"), h && part(h, "hour")] : h ? [part(h, "hour"), m && part(m, "minute")] : [part(m, "minute")];
  return `Idle for ${bits.filter(Boolean).join(" ")}`;
}

// "#a @#b +#c" from RPL_WHOISCHANNELS, with the prefix kept as a role.
export function parseWhoisChannels(text) {
  return String(text || "").split(/\s+/).filter(Boolean).map(tok => {
    const m = tok.match(/^([~&@%+]*)([#&!+].*)$/);
    return m ? { name: m[2], prefix: m[1] } : null;
  }).filter(Boolean);
}
