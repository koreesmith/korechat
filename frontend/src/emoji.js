// Emoji: search, :shortcode: completion and a lazily loaded dataset.
// The data (about 600 KB) is a separate chunk, fetched the first time someone
// opens the picker or types a colon.

export const GROUPS = [
  { id: 0, label: "Smileys", icon: "😀" },
  { id: 1, label: "People", icon: "👋" },
  { id: 3, label: "Animals and nature", icon: "🐻" },
  { id: 4, label: "Food and drink", icon: "🍔" },
  { id: 5, label: "Travel and places", icon: "🚗" },
  { id: 6, label: "Activities", icon: "⚽" },
  { id: 7, label: "Objects", icon: "💡" },
  { id: 8, label: "Symbols", icon: "❤️" },
  { id: 9, label: "Flags", icon: "🏁" },
];

// compact: emojibase compact data; shortcodes: { HEXCODE: name | [names] }
export function buildIndex(compact, shortcodes) {
  const out = [];
  for (const e of compact) {
    if (e.group === 2 || e.group === undefined) continue; // skin tone and hair components
    const raw = shortcodes[e.hexcode];
    const codes = raw ? (Array.isArray(raw) ? raw : [raw]) : [];
    out.push({ char: e.unicode, name: e.label, codes, tags: e.tags || [], group: e.group, order: e.order });
  }
  return out.sort((a, b) => a.order - b.order);
}

const score = (e, q) => {
  let best = 0;
  for (const c of e.codes) {
    if (c === q) best = Math.max(best, 100);
    else if (c.startsWith(q)) best = Math.max(best, 80 - Math.min(c.length - q.length, 20));
    else if (c.includes(q)) best = Math.max(best, 40);
  }
  const n = e.name.toLowerCase();
  if (n === q) best = Math.max(best, 90);
  else if (n.startsWith(q)) best = Math.max(best, 60);
  else if (n.split(/\s+/).some(w => w.startsWith(q))) best = Math.max(best, 50);
  else if (n.includes(q)) best = Math.max(best, 30);
  if (e.tags.some(t => t === q)) best = Math.max(best, 45);
  else if (e.tags.some(t => t.startsWith(q))) best = Math.max(best, 20);
  return best;
};

export function searchEmoji(index, query, limit = 24) {
  const q = (query || "").trim().toLowerCase().replace(/^:/, "").replace(/\s+/g, " ");
  if (!q) return [];
  return index
    .map(e => ({ e, s: score(e, q) }))
    .filter(x => x.s > 0)
    .sort((a, b) => b.s - a.s || a.e.order - b.e.order)
    .slice(0, limit)
    .map(x => x.e);
}

// The ":sm" being typed just before the caret, or null. Needs two characters
// after the colon and the colon at the start of the text or after a space, so
// times like 10:30 and links are left alone.
export function shortcodeAt(text, caret) {
  const before = text.slice(0, caret);
  const m = /(^|\s):([a-z0-9_+-]{2,})$/i.exec(before);
  return m ? { start: caret - m[2].length - 1, query: m[2].toLowerCase() } : null;
}

// Swap a typed query for the chosen emoji. Returns { text, caret }.
export function applyEmoji(text, caret, start, char) {
  const next = text.slice(0, start) + char + " " + text.slice(caret);
  return { text: next, caret: start + char.length + 1 };
}

// Insert at the caret (picker clicks).
export function insertAt(text, caret, char) {
  return { text: text.slice(0, caret) + char + text.slice(caret), caret: caret + char.length };
}

// :tada: written out in full becomes the emoji. Unknown names stay as typed.
export function replaceShortcodes(text, index) {
  if (!text.includes(":")) return text;
  const map = replaceShortcodes.cache?.index === index ? replaceShortcodes.cache.map : (() => {
    const m = new Map();
    for (const e of index) for (const c of e.codes) if (!m.has(c)) m.set(c, e.char);
    replaceShortcodes.cache = { index, map: m };
    return m;
  })();
  return text.replace(/(^|[^:\w]):([a-z0-9_+-]+):(?![\w:])/gi, (all, pre, name) => map.has(name.toLowerCase()) ? pre + map.get(name.toLowerCase()) : all);
}

const RECENT_KEY = "kc_recent_emoji";
export function recentEmoji() {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]").filter(x => typeof x === "string").slice(0, 24); } catch { return []; }
}
export function rememberEmoji(char) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([char, ...recentEmoji().filter(c => c !== char)].slice(0, 24))); } catch { /* storage unavailable */ }
}

let loading = null;
export function loadEmoji() {
  if (!loading) {
    loading = Promise.all([
      import("emojibase-data/en/compact.json"),
      import("emojibase-data/en/shortcodes/github.json"),
    ]).then(([c, s]) => buildIndex(c.default, s.default)).catch(e => { loading = null; throw e; });
  }
  return loading;
}
