import { useSyncExternalStore } from "react";
import { API_BASE } from "./config.js";

// Emoji reactions, kept by message id. Reactions arrive as TAGMSG lines and
// from the server's record of a window; both end up here. Adding the same
// reaction twice changes nothing, so the two sources can overlap freely.

const ROOT = API_BASE.replace("/networks", "");
const data = new Map();      // `${netId}::${msgid}` -> Map(emoji -> Set(nick as typed))
const snaps = new Map();     // key -> frozen array for useSyncExternalStore
const listeners = new Set();
const EMPTY = Object.freeze([]);
const keyOf = (netId, msgid) => `${netId}::${msgid}`;

function changed(key) {
  snaps.delete(key);
  listeners.forEach(l => l());
}

export function addReaction(netId, msgid, nick, emoji) {
  if (!msgid || !nick || !emoji) return;
  const k = keyOf(netId, msgid);
  const byEmoji = data.get(k) || data.set(k, new Map()).get(k);
  const nicks = byEmoji.get(emoji) || byEmoji.set(emoji, new Map()).get(emoji);
  if (nicks.has(nick.toLowerCase())) return;
  nicks.set(nick.toLowerCase(), nick);
  changed(k);
}

export function removeReaction(netId, msgid, nick, emoji) {
  const k = keyOf(netId, msgid);
  const nicks = data.get(k)?.get(emoji);
  if (!nicks || !nicks.delete((nick || "").toLowerCase())) return;
  if (!nicks.size) data.get(k).delete(emoji);
  if (!data.get(k).size) data.delete(k);
  changed(k);
}

// What the page shows under a message: [{ emoji, nicks: [...] }], in the order
// the emoji were first used.
export function reactionsFor(netId, msgid) {
  const k = keyOf(netId, msgid);
  if (!snaps.has(k)) {
    const m = data.get(k);
    snaps.set(k, m ? Object.freeze([...m].map(([emoji, nicks]) => Object.freeze({ emoji, nicks: [...nicks.values()] }))) : EMPTY);
  }
  return snaps.get(k);
}

export function useReactions(netId, msgid) {
  return useSyncExternalStore(
    cb => { listeners.add(cb); return () => listeners.delete(cb); },
    () => (msgid ? reactionsFor(netId, msgid) : EMPTY),
  );
}

// Take reactions off a TAGMSG's tags. Returns true when the line was one.
export function applyReactionTags(netId, nick, tags) {
  const parent = tags["+draft/reply"];
  if (!parent) return false;
  if (tags["+draft/react"]) { addReaction(netId, parent, nick, tags["+draft/react"]); return true; }
  if (tags["+draft/unreact"]) { removeReaction(netId, parent, nick, tags["+draft/unreact"]); return true; }
  return false;
}

export function mine(list, emoji, myNick) {
  const r = list.find(x => x.emoji === emoji);
  return !!r && r.nicks.some(n => n.toLowerCase() === (myNick || "").toLowerCase());
}

// The IRC line that adds or removes one's own reaction.
export function reactionLine(target, msgid, emoji, remove) {
  return `@+draft/${remove ? "unreact" : "react"}=${emoji};+draft/reply=${msgid} TAGMSG ${target}`;
}

export async function loadReactions(netId, target) {
  try {
    const r = await fetch(`${ROOT}/reactions?network_id=${encodeURIComponent(netId)}&target=${encodeURIComponent(target)}`, { credentials: "include" });
    if (!r.ok) return;
    for (const x of await r.json()) addReaction(netId, x.msgid, x.nick, x.emoji);
  } catch { /* offline: live updates still arrive */ }
}

export function clearReactions() { data.clear(); snaps.clear(); listeners.forEach(l => l()); }
