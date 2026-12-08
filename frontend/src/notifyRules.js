// When a message should raise a browser notification.
//
// Preferences (saved with the other notification settings, and on the server
// so they follow the person between devices):
//   mentions, dms          master switches, on unless false
//   onlyWhenHidden         only when the tab is not in front, on unless false
//   dndUntil               milliseconds since the epoch; no notifications until then
//   quiet                  { enabled, start: "22:00", end: "07:00", allowDMs } repeating daily
//   levels                 { "netId::window": "all" | "mentions" | "none" }
//   netLevels              { netId: "all" | "mentions" | "none" }, the default for a network
//   keywords               words that count like a mention everywhere
//   windowKeywords         { "netId::window": [words] }, extra words for one window
//   windowQuiet            { "netId::window": { enabled, start, end, allowDMs } }
//
// Precedence, the same on the server (internal/push/rules.go) and checked by
// the same cases (internal/push/testdata/notify_rules.json):
//   1. a pause stops everything;
//   2. what a window gets: muted, else its own choice, else its network's
//      choice, else direct messages every message and channels mentions only;
//      "nothing" stops everything;
//   3. the direct messages master switch;
//   4. quiet hours (everywhere, or for that window) stop everything, except
//      direct messages when the person allowed those;
//   5. "every message" notifies; otherwise the line must name you or hold a keyword.

import { containsWord } from "./mentions.js";

export const LEVELS = ["mentions", "all", "none"];
export const LEVEL_LABEL = { mentions: "Mentions only", all: "Every message", none: "Nothing" };

const minutes = hhmm => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

// True inside the daily quiet hours. A range such as 22:00 to 07:00 crosses midnight.
export function quietNow(quiet, now = new Date()) {
  if (!quiet || !quiet.enabled) return false;
  const a = minutes(quiet.start), b = minutes(quiet.end);
  if (a === null || b === null || a === b) return false;
  const t = now.getHours() * 60 + now.getMinutes();
  return a < b ? t >= a && t < b : t >= a || t < b;
}

export function dndActive(prefs, now = new Date()) {
  return (prefs?.dndUntil || 0) > now.getTime() || quietNow(prefs?.quiet, now);
}

// Keys are "netId::window". Windows compare without regard to case, as IRC does.
export const netOf = key => { const i = String(key).indexOf("::"); return i < 0 ? "" : key.slice(0, i); };
const ci = (map, key) => {
  if (!map) return undefined;
  if (key in map) return map[key];
  const k = String(key).toLowerCase();
  const hit = Object.keys(map).find(x => x.toLowerCase() === k);
  return hit === undefined ? undefined : map[hit];
};

// Where a window's level comes from: "muted", "window", "network" or "default".
export function levelSource(prefs, key, isDM, muted) {
  if (muted) return { level: "none", from: "muted" };
  const own = ci(prefs?.levels, key);
  if (LEVELS.includes(own)) return { level: own, from: "window" };
  const net = ci(prefs?.netLevels, netOf(key));
  if (LEVELS.includes(net)) return { level: net, from: "network" };
  return { level: isDM ? "all" : "mentions", from: "default" };
}

export function levelFor(prefs, key, isDM, muted) {
  return levelSource(prefs, key, isDM, muted).level;
}

// The global and the window's own keywords, trimmed, without blanks.
export function keywordsFor(prefs, key) {
  const list = [...(prefs?.keywords || []), ...(ci(prefs?.windowKeywords, key) || [])];
  return list.map(w => String(w).trim()).filter(Boolean);
}

export function keywordHit(prefs, key, text) {
  return keywordsFor(prefs, key).some(w => containsWord(text, w));
}

// The quiet hours that apply to this window right now, or null.
function quietBlocking(prefs, key, isDM, now) {
  for (const q of [prefs?.quiet, ci(prefs?.windowQuiet, key)]) {
    if (quietNow(q, now) && !(isDM && q.allowDMs)) return q;
  }
  return null;
}

// "Paused until 3:42 PM", "Quiet hours until 7:00 AM", or "".
export function pauseNote(prefs, now = new Date()) {
  const fmt = d => `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${d.getHours() < 12 ? "AM" : "PM"}`;
  if ((prefs?.dndUntil || 0) > now.getTime()) return `Paused until ${fmt(new Date(prefs.dndUntil))}`;
  if (quietNow(prefs?.quiet, now)) {
    const end = minutes(prefs.quiet.end);
    return `Quiet hours until ${fmt(new Date(2000, 0, 1, Math.floor(end / 60), end % 60))}`;
  }
  return "";
}

// A pause of n hours from now, or until 8 AM tomorrow when hours is "tomorrow".
export function pauseUntil(hours, now = new Date()) {
  if (hours === "tomorrow") {
    const d = new Date(now);
    d.setDate(d.getDate() + 1);
    d.setHours(8, 0, 0, 0);
    return d.getTime();
  }
  return now.getTime() + hours * 3600000;
}

// isMention: the line names you. isDM: a direct message. text: the line, for keywords.
export function shouldNotify({ prefs = {}, key, isDM, isMention, text = "", muted, tabVisible, now = new Date() }) {
  if (prefs.onlyWhenHidden !== false && tabVisible) return false;
  if ((prefs.dndUntil || 0) > now.getTime()) return false;
  const level = levelFor(prefs, key, isDM, muted);
  if (level === "none") return false;
  if (isDM && prefs.dms === false) return false;
  if (quietBlocking(prefs, key, isDM, now)) return false;
  if (level === "all") return true;
  if (isMention && (isDM || prefs.mentions !== false)) return true;
  return keywordHit(prefs, key, text);
}

const clock = (hhmm) => {
  const m = minutes(hhmm);
  const d = new Date(2000, 0, 1, Math.floor(m / 60), m % 60);
  return `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${d.getHours() < 12 ? "AM" : "PM"}`;
};

// One plain sentence for what a window does now, so nobody has to work it out
// from several settings. "Pushes only for mentions", "Muted", and so on, with
// where the choice came from and any quiet hours on top.
export function effectiveText(prefs, key, isDM, muted, now = new Date()) {
  if ((prefs?.dndUntil || 0) > now.getTime()) return pauseNote(prefs, now) + ", so nothing notifies you";
  const { level, from } = levelSource(prefs, key, isDM, muted);
  const kw = keywordsFor(prefs, key).length > 0;
  const base = level === "none" ? (from === "muted" ? "Muted: nothing notifies you" : "Nothing notifies you")
    : level === "all" ? "Every message notifies you"
    : kw ? "Only mentions and your keywords notify you" : "Only mentions notify you";
  const via = from === "window" ? " (set for this one)" : from === "network" ? " (the network's setting)" : "";
  let out = base + via;
  if (level !== "none") {
    const q = quietBlocking(prefs, key, isDM, now);
    if (q) out += `. Quiet until ${clock(q.end)}`;
    else if (isDM && [prefs?.quiet, ci(prefs?.windowQuiet, key)].some(x => quietNow(x, now))) out += ". Quiet hours are on, but direct messages still come through";
    else if (prefs?.quiet?.enabled || ci(prefs?.windowQuiet, key)?.enabled) out += `. Quiet hours ${clock((ci(prefs?.windowQuiet, key)?.enabled ? ci(prefs?.windowQuiet, key) : prefs.quiet).start)} to ${clock((ci(prefs?.windowQuiet, key)?.enabled ? ci(prefs?.windowQuiet, key) : prefs.quiet).end)}`;
  }
  return out;
}

// ── Editing, kept pure so the screen stays simple and the edits can be tested.
// Each returns new preferences; an empty choice removes the entry so settings
// nobody changed stay absent (and old settings keep working untouched).
const without = (map, key) => { const out = { ...(map || {}) }; delete out[key]; return out; };
const put = (prefs, field, key, value, empty) => ({
  ...prefs, [field]: empty ? without(prefs?.[field], key) : { ...(prefs?.[field] || {}), [key]: value },
});

// level: "all" | "mentions" | "none", or "" to follow the network (or the default).
export const setWindowLevel = (prefs, key, level) => put(prefs, "levels", key, level, !LEVELS.includes(level));
export const setNetLevel = (prefs, netId, level) => put(prefs, "netLevels", netId, level, !LEVELS.includes(level));
export const setWindowKeywords = (prefs, key, list) => {
  const clean = [...new Set((list || []).map(w => String(w).trim()).filter(Boolean))].slice(0, 20);
  return put(prefs, "windowKeywords", key, clean, clean.length === 0);
};
export const setGlobalKeywords = (prefs, list) => {
  const clean = [...new Set((list || []).map(w => String(w).trim()).filter(Boolean))].slice(0, 50);
  return { ...prefs, keywords: clean };
};
export const setWindowQuiet = (prefs, key, quiet) => put(prefs, "windowQuiet", key, quiet, !quiet);
