// Input history: pure helpers for the arrow-key recall in the input bar.
// Entries are kept newest first.

export const HISTORY_CAP = 200;

// Lines that may carry credentials. Mirrors the server (store.SensitiveInput),
// which drops them too; the client also skips them so they are not recalled.
const SERVICES = new Set(["nickserv", "ns", "authserv", "userserv", "saslserv", "q", "x", "loginserv"]);
const service = nick => (nick || "").trim().toLowerCase().split("@")[0];

export function isSensitiveInput(target, text) {
  if (SERVICES.has(service(target))) return true;
  const f = (text || "").trim().split(/\s+/);
  if (!f[0] || !f[0].startsWith("/")) return false;
  const cmd = f[0].slice(1).toLowerCase();
  if (["pass", "oper", "identify", "id", "ns", "nickserv", "authserv", "userserv",
       "sasl", "login", "auth", "authenticate", "ghost", "recover", "release"].includes(cmd)) return true;
  if (["msg", "m", "query", "q", "notice", "privmsg", "squery"].includes(cmd)) return f.length > 1 && SERVICES.has(service(f[1]));
  if (cmd === "quote" || cmd === "raw") {
    const sub = (f[1] || "").toLowerCase();
    if (["pass", "oper", "authenticate", "nickserv", "ns", "identify"].includes(sub)) return true;
    if (sub === "privmsg" || sub === "notice") return f.length > 2 && SERVICES.has(service(f[2]));
  }
  return false;
}

// Add a sent line to the front, skipping an immediate repeat, and cap the list.
export function pushEntry(entries, text) {
  const t = (text || "").trim();
  if (!t || entries[0] === t) return entries;
  return [t, ...entries].slice(0, HISTORY_CAP);
}

// Merge what the server returned with lines sent before it arrived.
export function mergeEntries(local, server) {
  const out = [];
  for (const t of [...local, ...server]) if (out[out.length - 1] !== t) out.push(t);
  return out.slice(0, HISTORY_CAP);
}

// One arrow key press. State is { idx, draft } with idx -1 meaning "not
// browsing". Up from a fresh box remembers what was typed; Down past the
// newest entry gives it back. Returns the new state and the text to show
// (null when nothing should change).
export function navigate(entries, state, dir, current) {
  if (dir === "up") {
    if (entries.length === 0) return { state, value: null };
    const draft = state.idx === -1 ? current : state.draft;
    const idx = Math.min(state.idx + 1, entries.length - 1);
    return { state: { idx, draft }, value: entries[idx] };
  }
  if (state.idx === -1) return { state, value: null };
  const idx = state.idx - 1;
  return { state: { idx, draft: state.draft }, value: idx === -1 ? state.draft : entries[idx] };
}
