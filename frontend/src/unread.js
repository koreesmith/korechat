// Unread counts that come from the bouncer's read markers.

const lower = s => String(s || "").toLowerCase();

// Turns the bouncer's list into counts keyed the way the page keys windows.
//   windows:   [{ network_id, target, name, count, mentions, first_cursor }]
//   existing:  keys of windows the page already has ("netId::name")
//   isChan:    tells a channel name from a nick
// Returns { counts, mentions, first, create } where create lists direct
// message windows that have unread lines but are not open yet.
export function planUnread(windows, existing, isChan) {
  const byLower = new Map();
  for (const k of existing) byLower.set(lower(k), k);
  const out = { counts: {}, mentions: {}, first: {}, create: [] };
  for (const w of windows || []) {
    if (!w.count) continue;
    let key = byLower.get(lower(`${w.network_id}::${w.name || w.target}`));
    if (!key) {
      if (isChan(w.name || w.target)) continue; // a channel that is not joined here
      const name = w.name || w.target;
      key = `${w.network_id}::${name}`;
      out.create.push({ netId: w.network_id, name });
    }
    out.counts[key] = w.count;
    out.mentions[key] = w.mentions || 0;
    out.first[key] = w.first_cursor || "";
  }
  return out;
}

// Microseconds since the epoch from a cursor "<micro>.<id>", or 0.
export function cursorMicro(cursor) {
  const n = Number(String(cursor || "").split(".")[0]);
  return Number.isFinite(n) ? n : 0;
}

// Index of the first message at or after the cursor's time that someone else
// wrote, or -1. Message times carry milliseconds, the cursor microseconds.
export function firstUnreadIndex(msgs, cursor, me) {
  const ts = cursorMicro(cursor);
  if (!ts) return -1;
  const meL = lower(me);
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (!m.time || m.type === "system") continue;
    if (me && lower(m.nick) === meL) continue;
    if (Date.parse(m.time) * 1000 >= ts - 999) return i;
  }
  return -1;
}

// "3 new messages since 3:42 PM"
export function unreadSummary(count, sinceIso) {
  const n = `${count} new message${count === 1 ? "" : "s"}`;
  if (!sinceIso) return n;
  const d = new Date(sinceIso);
  if (Number.isNaN(d.getTime())) return n;
  const h = d.getHours(), m = String(d.getMinutes()).padStart(2, "0");
  return `${n} since ${h % 12 || 12}:${m} ${h < 12 ? "AM" : "PM"}`;
}
