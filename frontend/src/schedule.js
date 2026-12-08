// Scheduled messages: the times offered, turning a typed line into what is
// stored, and how the waiting list reads. Times are worked out in the person's
// own time zone; the server only ever sees instants.

// The browser's time zone name, "" when it cannot say.
export const localZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { return ""; } };

// The wall clock in a zone at an instant: { y, mo, d, h, mi, dow } (dow 0 is Sunday).
export function wallClock(ms, tz) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz || undefined, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", weekday: "short" });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, dow: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday) };
}

// How far the zone is ahead of UTC at an instant, in milliseconds.
function offset(ms, tz) {
  const w = wallClock(ms, tz);
  return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi) - Math.floor(ms / 60000) * 60000;
}

// The instant at which a zone's wall clock reads y-mo-d h:mi. A time that
// happens twice (clocks going back) is the first one; a time that never
// happens (clocks going forward) is moved on by the length of the jump.
export function zonedInstant(y, mo, d, h, mi, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const o1 = offset(guess, tz);
  let t = guess - o1;
  const o2 = offset(t, tz);
  if (o1 === o2) return t;
  t = guess - o2;
  if (offset(t, tz) === o2) return t;
  return guess - o1; // in the gap
}

// "2026-12-08T09:00" as typed in a date and time box, in the zone.
export function parseLocal(str, tz) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(str || "");
  return m ? zonedInstant(+m[1], +m[2], +m[3], +m[4], +m[5], tz) : null;
}

// The value for a date and time box showing an instant in the zone.
export function toLocalInput(ms, tz) {
  const w = wallClock(ms, tz), p = n => String(n).padStart(2, "0");
  return `${w.y}-${p(w.mo)}-${p(w.d)}T${p(w.h)}:${p(w.mi)}`;
}

// Quick choices from now: [{ label, at }] with `at` in milliseconds.
export function quickChoices(now, tz) {
  const w = wallClock(now, tz);
  const out = [{ label: "In 1 hour", at: now + 3600000 }];
  const evening = zonedInstant(w.y, w.mo, w.d, 18, 0, tz);
  if (evening - now > 2 * 3600000) out.push({ label: "This evening, 6:00 PM", at: evening });
  const next = Date.UTC(w.y, w.mo - 1, w.d + 1);
  const n = new Date(next);
  out.push({ label: "Tomorrow, 9:00 AM", at: zonedInstant(n.getUTCFullYear(), n.getUTCMonth() + 1, n.getUTCDate(), 9, 0, tz) });
  const ahead = ((8 - w.dow) % 7) || 7; // days until the next Monday
  const mon = new Date(Date.UTC(w.y, w.mo - 1, w.d + ahead));
  if (ahead > 1) out.push({ label: "Monday, 9:00 AM", at: zonedInstant(mon.getUTCFullYear(), mon.getUTCMonth() + 1, mon.getUTCDate(), 9, 0, tz) });
  return out;
}

// What can be scheduled: a plain message or /me. Anything else that starts
// with a slash is a command, which cannot wait. "//" is a message that begins
// with a slash. Returns { text, action } or { error }.
export function scheduleParts(line) {
  const v = String(line || "").trim();
  const me = /^\/me\s+([\s\S]+)$/i.exec(v);
  if (me) return { text: me[1].trim(), action: true };
  if (v.startsWith("/") && !v.startsWith("//")) return { error: "Only plain messages and /me can be scheduled. Commands run when you press Send." };
  if (!v) return { error: "Write a message first." };
  return { text: v, action: false };
}

// "Tue, Dec 8, 9:00 AM" (adds the year when it is not this year).
export function whenText(ms, tz, now = Date.now()) {
  const w = wallClock(ms, tz), nowY = wallClock(now, tz).y;
  const day = new Intl.DateTimeFormat("en-US", { timeZone: tz || undefined, weekday: "short", month: "short", day: "numeric", year: w.y === nowY ? undefined : "numeric" }).format(new Date(ms));
  const h = w.h % 12 || 12;
  return `${day}, ${h}:${String(w.mi).padStart(2, "0")} ${w.h < 12 ? "AM" : "PM"}`;
}

// One line about where a waiting message stands.
export function statusText(m, tz, now = Date.now()) {
  const when = whenText(Date.parse(m.due_at), tz, now);
  switch (m.status) {
    case "sent": return "Sent";
    case "dropped": return m.note || "Not sent: the other person did not come back in time";
    case "missed": return m.note || "Missed while the server was not running";
    case "failed": return m.note || "Not sent";
    case "sending": return "Sending now";
    default:
      if (m.when_back && m.latest_at) return `From ${when}, when ${m.target} is back (${m.on_latest === "drop" ? "dropped" : "sent anyway"} at ${whenText(Date.parse(m.latest_at), tz, now)})`;
      return m.note ? `${when}. ${m.note}` : when;
  }
}

// Messages that need the person's attention (missed or not sent).
export const needsAttention = list => (list || []).filter(m => m.status === "missed" || m.status === "failed");
