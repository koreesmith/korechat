import { useSyncExternalStore } from "react";
import { API_BASE } from "./config.js";

// Saved messages and reminders. The server keeps them; this is the page's copy.

const ROOT = API_BASE.replace("/networks", "");
let items = [];
const listeners = new Set();
const set = next => { items = next; listeners.forEach(l => l()); };
const J = { "Content-Type": "application/json" };

export function useSaved() {
  return useSyncExternalStore(cb => { listeners.add(cb); return () => listeners.delete(cb); }, () => items);
}
export const savedItems = () => items;
export const findSaved = (netId, msgid) => items.find(x => x.network_id === netId && x.msgid === msgid) || null;

export async function loadSaved() {
  try {
    const r = await fetch(`${ROOT}/saved`, { credentials: "include" });
    if (r.ok) set(await r.json());
  } catch { /* offline: keep what is shown */ }
}

// Keep a message, optionally with a reminder at a time. Resolves with the item
// or an error text.
export async function saveMessage(netId, target, msg, remindAt) {
  const body = {
    network_id: netId, target, msgid: msg.msgid, nick: msg.nick, text: msg.text, msg_time: msg.time,
    ...(remindAt ? { remind_at: new Date(remindAt).toISOString() } : {}),
  };
  try {
    const r = await fetch(`${ROOT}/saved`, { method: "POST", credentials: "include", headers: J, body: JSON.stringify(body) });
    const data = await r.json();
    if (!r.ok) return { error: data.error || "could not save" };
    set([data, ...items.filter(x => x.id !== data.id)]);
    return { item: data };
  } catch { return { error: "could not reach the server" }; }
}

export async function clearReminder(item) {
  try {
    const r = await fetch(`${ROOT}/saved`, { method: "POST", credentials: "include", headers: J,
      body: JSON.stringify({ network_id: item.network_id, target: item.target, msgid: item.msgid, nick: item.nick, text: item.text, clear_reminder: true }) });
    if (r.ok) { const d = await r.json(); set(items.map(x => (x.id === d.id ? d : x))); }
  } catch { /* try again later */ }
}

export async function unsave(item) {
  try {
    const r = await fetch(`${ROOT}/saved/${item.id}`, { method: "DELETE", credentials: "include" });
    if (r.ok || r.status === 404) set(items.filter(x => x.id !== item.id));
  } catch { /* try again later */ }
}

// The times offered by "Remind me". The next morning is 9:00 tomorrow in the
// person's own time.
export function reminderOptions(now = new Date()) {
  const plus = ms => new Date(now.getTime() + ms);
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  return [
    { label: "In 20 minutes", at: plus(20 * 60000) },
    { label: "In 1 hour", at: plus(3600000) },
    { label: "In 3 hours", at: plus(3 * 3600000) },
    { label: "Tomorrow at 9:00", at: tomorrow },
  ];
}

// "in 20 minutes", "at 9:00 tomorrow", for showing when a reminder is due.
export function whenText(at, now = new Date()) {
  const d = new Date(at);
  const ms = d - now;
  if (ms <= 0) return "due now";
  if (ms < 3600000) return `in ${Math.max(1, Math.round(ms / 60000))} min`;
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const sameDay = d.toDateString() === now.toDateString();
  const next = new Date(now); next.setDate(next.getDate() + 1);
  if (sameDay) return `at ${time}`;
  if (d.toDateString() === next.toDateString()) return `tomorrow at ${time}`;
  return `${d.toLocaleDateString([], { month: "short", day: "numeric" })} at ${time}`;
}

// Reads the notice the server sends when a reminder is due.
export function parseReminder(text) {
  if (!text.startsWith("reminder:")) return null;
  try {
    const r = JSON.parse(text.slice(9));
    return r && r.msgid ? r : null;
  } catch { return null; }
}

export function resetSaved() { set([]); }
