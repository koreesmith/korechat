import { test } from "node:test";
import assert from "node:assert/strict";
import { zonedInstant, parseLocal, toLocalInput, quickChoices, scheduleParts, whenText, statusText, wallClock, needsAttention } from "../src/schedule.js";

const CHI = "America/Chicago";
const iso = ms => new Date(ms).toISOString();

test("a wall clock time becomes the right instant in a zone", () => {
  assert.equal(iso(zonedInstant(2026, 12, 8, 9, 0, CHI)), "2026-12-08T15:00:00.000Z"); // CST, UTC-6
  assert.equal(iso(zonedInstant(2026, 7, 8, 9, 0, CHI)), "2026-07-08T14:00:00.000Z");  // CDT, UTC-5
  assert.equal(iso(zonedInstant(2026, 12, 8, 9, 0, "UTC")), "2026-12-08T09:00:00.000Z");
  assert.equal(iso(zonedInstant(2026, 12, 8, 9, 0, "Asia/Kolkata")), "2026-12-08T03:30:00.000Z");
});

test("clocks going forward: a time that never happens moves on by the jump", () => {
  // Chicago, 8 March 2026: 02:00 becomes 03:00
  assert.equal(iso(zonedInstant(2026, 3, 8, 1, 59, CHI)), "2026-03-08T07:59:00.000Z");
  assert.equal(iso(zonedInstant(2026, 3, 8, 2, 30, CHI)), "2026-03-08T08:30:00.000Z"); // reads 03:30 CDT
  assert.equal(iso(zonedInstant(2026, 3, 8, 3, 0, CHI)), "2026-03-08T08:00:00.000Z");
});

test("clocks going back: a time that happens twice is the first one", () => {
  // Chicago, 1 November 2026: 02:00 CDT becomes 01:00 CST
  assert.equal(iso(zonedInstant(2026, 11, 1, 1, 30, CHI)), "2026-11-01T06:30:00.000Z"); // 01:30 CDT
  assert.equal(iso(zonedInstant(2026, 11, 1, 2, 30, CHI)), "2026-11-01T08:30:00.000Z"); // 02:30 CST
});

test("the date and time box round trips", () => {
  const ms = parseLocal("2026-12-08T09:05", CHI);
  assert.equal(iso(ms), "2026-12-08T15:05:00.000Z");
  assert.equal(toLocalInput(ms, CHI), "2026-12-08T09:05");
  assert.equal(parseLocal("nonsense", CHI), null);
  assert.equal(parseLocal("", CHI), null);
});

test("quick choices: an hour, this evening, tomorrow, Monday", () => {
  const now = zonedInstant(2026, 12, 9, 10, 15, CHI); // a Wednesday morning
  const q = quickChoices(now, CHI);
  assert.deepEqual(q.map(x => x.label), ["In 1 hour", "This evening, 6:00 PM", "Tomorrow, 9:00 AM", "Monday, 9:00 AM"]);
  assert.equal(q[0].at, now + 3600000);
  assert.equal(toLocalInput(q[1].at, CHI), "2026-12-09T18:00");
  assert.equal(toLocalInput(q[2].at, CHI), "2026-12-10T09:00");
  assert.equal(toLocalInput(q[3].at, CHI), "2026-12-14T09:00");
});

test("quick choices skip this evening when it is soon, and Monday when it is tomorrow", () => {
  const late = zonedInstant(2026, 12, 9, 17, 0, CHI);
  assert.ok(!quickChoices(late, CHI).some(x => /evening/.test(x.label)));
  const sunday = zonedInstant(2026, 12, 13, 20, 0, CHI);
  const q = quickChoices(sunday, CHI);
  assert.deepEqual(q.map(x => x.label), ["In 1 hour", "Tomorrow, 9:00 AM"]);
  assert.equal(toLocalInput(q[1].at, CHI), "2026-12-14T09:00");
  const friday = zonedInstant(2026, 12, 11, 20, 0, CHI);
  assert.equal(toLocalInput(quickChoices(friday, CHI).at(-1).at, CHI), "2026-12-14T09:00");
});

test("quick choices follow the zone across a daylight saving change", () => {
  // Saturday night before clocks go forward in Chicago: tomorrow 9:00 is CDT
  const now = zonedInstant(2026, 3, 7, 21, 0, CHI);
  const tomorrow = quickChoices(now, CHI).find(x => /Tomorrow/.test(x.label));
  assert.equal(iso(tomorrow.at), "2026-03-08T14:00:00.000Z");
  assert.equal(toLocalInput(tomorrow.at, CHI), "2026-03-08T09:00");
  // across the end of the year
  const nye = zonedInstant(2026, 12, 31, 22, 0, CHI);
  assert.equal(toLocalInput(quickChoices(nye, CHI).find(x => /Tomorrow/.test(x.label)).at, CHI), "2027-01-01T09:00");
});

test("the wall clock is read in the zone, not the machine's", () => {
  const w = wallClock(Date.UTC(2026, 11, 8, 3, 30), CHI);
  assert.deepEqual([w.y, w.mo, w.d, w.h, w.mi, w.dow], [2026, 12, 7, 21, 30, 1]);
});

test("only plain messages and /me can wait", () => {
  assert.deepEqual(scheduleParts("hello there"), { text: "hello there", action: false });
  assert.deepEqual(scheduleParts("  /me waves  "), { text: "waves", action: true });
  assert.deepEqual(scheduleParts("/ME waves"), { text: "waves", action: true });
  assert.deepEqual(scheduleParts("//shrug"), { text: "//shrug", action: false });
  assert.match(scheduleParts("/join #x").error, /Only plain messages and \/me/);
  assert.match(scheduleParts("/me").error, /Only plain messages/); // "/me" with nothing after it is a command
  assert.match(scheduleParts("   ").error, /Write a message/);
});

test("the list says when and how", () => {
  const now = zonedInstant(2026, 12, 7, 12, 0, CHI);
  assert.equal(whenText(zonedInstant(2026, 12, 8, 9, 0, CHI), CHI, now), "Tue, Dec 8, 9:00 AM");
  assert.equal(whenText(zonedInstant(2027, 1, 4, 15, 30, CHI), CHI, now), "Mon, Jan 4, 2027, 3:30 PM");
  const at = zonedInstant(2026, 12, 8, 9, 0, CHI);
  const base = { due_at: iso(at), target: "bob", status: "waiting" };
  assert.equal(statusText(base, CHI, now), "Tue, Dec 8, 9:00 AM");
  assert.match(statusText({ ...base, when_back: true, on_latest: "drop", latest_at: iso(at + 3600000) }, CHI, now), /^From Tue, Dec 8, 9:00 AM, when bob is back \(dropped at Tue, Dec 8, 10:00 AM\)$/);
  assert.equal(statusText({ ...base, status: "missed", note: "Missed it" }, CHI, now), "Missed it");
  assert.equal(statusText({ ...base, status: "sent" }, CHI, now), "Sent");
  assert.deepEqual(needsAttention([{ status: "waiting" }, { status: "missed" }, { status: "failed" }, { status: "sent" }]).map(m => m.status), ["missed", "failed"]);
});
