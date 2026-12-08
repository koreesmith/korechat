// The away digest: when to show it, and the words in it. The numbers come from
// the server (GET /api/v1/digest), which uses the same read markers as the
// unread counts.

// How long someone must be gone before the summary shows, in hours. 0 is off.
export const AWAY_CHOICES = [[0, "Never"], [1, "1 hour"], [3, "3 hours"], [8, "8 hours"], [24, "A day"]];
export const DEFAULT_AWAY_HOURS = 3;

export function awayHours(raw) {
  if (raw === null || raw === undefined || raw === "") return DEFAULT_AWAY_HOURS;
  const n = Number(raw);
  return AWAY_CHOICES.some(([h]) => h === n) ? n : DEFAULT_AWAY_HOURS;
}

// True when this device was last seen long enough ago. A device never seen
// before (lastSeen 0) is not "away": there is nothing to catch up on yet.
export function wasAway(lastSeenMs, nowMs, hours) {
  if (!hours || !lastSeenMs) return false;
  return nowMs - lastSeenMs >= hours * 3600000;
}

// "2 hours", "a day", "35 minutes": how long the person was gone.
export function awayFor(lastSeenMs, nowMs) {
  const mins = Math.max(1, Math.round((nowMs - lastSeenMs) / 60000));
  if (mins < 60) return `${mins} minute${mins === 1 ? "" : "s"}`;
  const hours = Math.round(mins / 60);
  if (hours < 36) return `${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"}`;
}

export const KIND_TITLE = { mention: "Mentions and replies", dm: "Direct messages", channel: "Busiest channels" };

// Places grouped under their heading, in the order the server sent them.
export function groupPlaces(places) {
  const out = [];
  for (const p of places || []) {
    let g = out[out.length - 1];
    if (!g || g.kind !== p.kind) { g = { kind: p.kind, title: KIND_TITLE[p.kind] || "", places: [] }; out.push(g); }
    g.places.push(p);
  }
  return out;
}

// What to show under a place: the lines that mention you (or answer you), or
// the newest line.
export function placeLines(p) {
  const lines = (p.lines && p.lines.length ? p.lines : p.latest ? [p.latest] : []).filter(l => l && l.text);
  return lines.map(l => ({ nick: l.nick, text: l.text }));
}

// "12 new in 3 places"
export function digestHeadline(places, total) {
  const n = (places || []).reduce((s, p) => s + (p.count || 0), 0);
  return `${n} new in ${total} place${total === 1 ? "" : "s"}`;
}

// How a place's count reads: "3 mentions", "2 replies", "14 new".
export function countLabel(p) {
  const parts = [];
  if (p.mentions > 0 && p.kind === "mention") parts.push(`${p.mentions} mention${p.mentions === 1 ? "" : "s"}`);
  if (p.replies > 0) parts.push(`${p.replies} repl${p.replies === 1 ? "y" : "ies"}`);
  if (!parts.length) parts.push(`${p.count} new`);
  return parts.join(", ");
}
