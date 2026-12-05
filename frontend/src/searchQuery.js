// Search box language and result display, kept free of React so it can be
// tested on its own.
//
//   from:alice  in:#dev  on:libera  before:2026-01-01  after:2025-12-01
//
// Everything else typed is the text to look for.

const KEYS = { from: "from", in: "in", on: "on", network: "on", before: "before", after: "after" };
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const validDate = s => DATE.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z"));
export function addDays(ymd, n) {
  const d = new Date(ymd + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// networks: [{ id, name }]
export function parseSearch(input, networks = []) {
  const out = { text: "", from: "", inWhere: "", networkId: "", networkName: "", before: "", after: "", notes: [], chips: [] };
  const words = [];
  for (const tok of (input || "").trim().split(/\s+/).filter(Boolean)) {
    const m = tok.match(/^([a-zA-Z]+):(.+)$/);
    const key = m && KEYS[m[1].toLowerCase()];
    if (!key) { words.push(tok); continue; }
    const val = m[2];
    if (key === "from") { out.from = val; out.chips.push({ key, label: `from ${val}` }); }
    else if (key === "in") { out.inWhere = val; out.chips.push({ key, label: `in ${val}` }); }
    else if (key === "on") {
      const q = val.toLowerCase();
      const net = networks.find(n => n.name.toLowerCase() === q) || networks.find(n => n.name.toLowerCase().includes(q));
      if (net) { out.networkId = net.id; out.networkName = net.name; out.chips.push({ key, label: `on ${net.name}` }); }
      else out.notes.push(`No network matches "${val}"`);
    } else if (!validDate(val)) {
      out.notes.push(`"${val}" is not a date. Use YYYY-MM-DD.`);
    } else {
      out[key] = val;
      out.chips.push({ key, label: `${key} ${val}` });
    }
  }
  out.text = words.join(" ");
  return out;
}

const isChan = s => /^[#&!+]/.test(s || "");

// Query string for /api/v1/logs. opts: { networkId, scope: {netId, chan}, mentions,
// includeActivity, type, since, limit, offset }
export function toLogParams(parsed, opts = {}) {
  const p = new URLSearchParams();
  const net = parsed.networkId || opts.networkId || (opts.scope && opts.scope.netId) || "";
  if (net) p.set("network_id", net);
  const where = parsed.inWhere || (opts.scope && opts.scope.chan) || "";
  if (where) p.set(isChan(where) ? "channel" : "conversation", where);
  if (parsed.from) p.set("nick", parsed.from);
  if (parsed.text) p.set("search", parsed.text);
  const from = parsed.after || opts.since || "";
  if (from) p.set("date_from", from);
  if (parsed.before) p.set("date_to", addDays(parsed.before, -1));
  if (opts.type) p.set("type", opts.type);
  else if (!opts.includeActivity) p.set("chat_only", "true");
  if (opts.mentions) p.set("mentions", "true");
  p.set("order", "desc");
  p.set("limit", String(opts.limit || 50));
  p.set("offset", String(opts.offset || 0));
  return p;
}

// Which conversation a log row belongs to.
export function windowOf(e) {
  if (e.channel) return { name: e.channel, kind: "channel" };
  if (e.target) return { name: e.target, kind: "dm" };
  return { name: "", kind: "server" };
}

// Group rows by network and conversation, keeping first-seen order.
export function groupResults(entries, networkName = id => id) {
  const groups = new Map();
  for (const e of entries) {
    const w = windowOf(e);
    const key = `${e.network_id}::${w.kind}::${w.name.toLowerCase()}`;
    if (!groups.has(key)) {
      const net = e.network_name || networkName(e.network_id);
      const label = w.kind === "channel" ? w.name : w.kind === "dm" ? `Direct messages with ${w.name}` : "Server messages";
      groups.set(key, { key, label, network: net, kind: w.kind, entries: [] });
    }
    groups.get(key).entries.push(e);
  }
  return [...groups.values()];
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function clock(d) {
  const h = d.getHours(), m = String(d.getMinutes()).padStart(2, "0");
  return `${h % 12 || 12}:${m} ${h < 12 ? "AM" : "PM"}`;
}
// "Today 3:42 PM", "Yesterday 3:42 PM", "Tuesday 3:42 PM", "Apr 18, 2026 3:42 PM"
export function friendlyTime(iso, now = new Date()) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff === 0) return `Today ${clock(d)}`;
  if (diff === 1) return `Yesterday ${clock(d)}`;
  if (diff > 1 && diff < 7) return `${DAYS[d.getDay()]} ${clock(d)}`;
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()} ${clock(d)}`;
}

// What a log row is, in plain words.
export function describe(e) {
  switch ((e.type || "").toUpperCase()) {
    case "PRIVMSG": return /^\u0001ACTION /.test(e.text) ? { kind: "action", label: "action" } : { kind: "message", label: "message" };
    case "NOTICE":  return { kind: "notice", label: "notice" };
    case "JOIN":    return { kind: "activity", label: "joined" };
    case "PART":    return { kind: "activity", label: "left" };
    case "QUIT":    return { kind: "activity", label: "quit" };
    case "KICK":    return { kind: "activity", label: "removed" };
    case "MODE":    return { kind: "activity", label: "mode change" };
    case "TOPIC":   return { kind: "activity", label: "topic change" };
    default:        return { kind: "other", label: (e.type || "").toLowerCase() };
  }
}

// The text to show for a row, with action markers removed.
export function bodyText(e) {
  const m = (e.text || "").match(/^\u0001ACTION (.*?)\u0001?$/s);
  return m ? `${e.nick} ${m[1]}` : e.text || "";
}

// Cut a snippet around the first match and mark the matches. Returns pieces
// [{ t, hit }] to render. radius is the context kept on each side.
export function snippet(text, query, radius = 90) {
  const t = text || "";
  const words = (query || "").split(/\s+/).filter(Boolean);
  if (!words.length) return [{ t: t.length > radius * 2 ? t.slice(0, radius * 2) + "…" : t, hit: false }];
  const re = new RegExp(words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gi");
  const first = t.search(re);
  let start = 0, end = t.length, pre = "", post = "";
  if (first > radius) { start = first - radius; pre = "…"; }
  if (t.length - first > radius * 2) { end = Math.max(first, start) + radius * 2; post = "…"; }
  const piece = t.slice(start, end);
  const out = [];
  let last = 0, m;
  re.lastIndex = 0;
  while ((m = re.exec(piece))) {
    if (m[0] === "") { re.lastIndex++; continue; }
    if (m.index > last) out.push({ t: piece.slice(last, m.index), hit: false });
    out.push({ t: m[0], hit: true });
    last = m.index + m[0].length;
  }
  if (last < piece.length) out.push({ t: piece.slice(last), hit: false });
  if (pre) out.unshift({ t: pre, hit: false });
  if (post) out.push({ t: post, hit: false });
  return out;
}

// Start date for the quick ranges.
export function sinceFor(range, now = new Date()) {
  const days = { day: 1, week: 7, month: 30, year: 365 }[range];
  if (!days) return "";
  return new Date(now.getTime() - days * 86400000).toISOString().slice(0, 10);
}
