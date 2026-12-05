// When a message should raise a browser notification.
//
// Preferences (saved with the other notification settings):
//   mentions, dms          master switches, on unless false
//   onlyWhenHidden         only when the tab is not in front, on unless false
//   dndUntil               milliseconds since the epoch; no notifications until then
//   quiet                  { enabled, start: "22:00", end: "07:00" } repeating daily
//   levels                 { "netId::window": "all" | "mentions" | "none" }
// A muted window never notifies. Without a level, direct messages notify for
// every message and channels only when they mention you.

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

export function levelFor(prefs, key, isDM, muted) {
  if (muted) return "none";
  const set = prefs?.levels?.[key];
  return LEVELS.includes(set) ? set : isDM ? "all" : "mentions";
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

// isMention: the line names you. isDM: a direct message.
export function shouldNotify({ prefs = {}, key, isDM, isMention, muted, tabVisible, now = new Date() }) {
  if (prefs.onlyWhenHidden !== false && tabVisible) return false;
  if (dndActive(prefs, now)) return false;
  const level = levelFor(prefs, key, isDM, muted);
  if (level === "none") return false;
  if (isDM && prefs.dms === false) return false;
  if (level === "all") return true;
  return !!isMention && (isDM || prefs.mentions !== false);
}
