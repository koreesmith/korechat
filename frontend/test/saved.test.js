import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.location = { protocol: "https:", host: "chat.test" };
const { reminderOptions, whenText, parseReminder, findSaved, resetSaved } = await import("../src/saved.js");

test("the offered times are in the future and tomorrow is nine in the morning", () => {
  const now = new Date(2026, 0, 5, 14, 30);
  const o = reminderOptions(now);
  assert.deepEqual(o.map(x => x.label), ["In 20 minutes", "In 1 hour", "In 3 hours", "Tomorrow at 9:00"]);
  assert.equal(o[0].at - now, 20 * 60000);
  assert.equal(o[2].at - now, 3 * 3600000);
  assert.deepEqual([o[3].at.getDate(), o[3].at.getHours(), o[3].at.getMinutes()], [6, 9, 0]);
  const late = reminderOptions(new Date(2026, 0, 31, 23, 50));
  assert.deepEqual([late[3].at.getMonth(), late[3].at.getDate()], [1, 1], "rolls into the next month");
});

test("due times read plainly", () => {
  const now = new Date(2026, 0, 5, 14, 30);
  assert.equal(whenText(new Date(2026, 0, 5, 14, 29), now), "due now");
  assert.equal(whenText(new Date(2026, 0, 5, 14, 50), now), "in 20 min");
  assert.match(whenText(new Date(2026, 0, 5, 18, 0), now), /^at /);
  assert.match(whenText(new Date(2026, 0, 6, 9, 0), now), /^tomorrow at /);
  assert.match(whenText(new Date(2026, 0, 9, 9, 0), now), /Jan 9 at /);
});

test("the reminder notice is read, and junk is not", () => {
  const r = parseReminder('reminder:{"id":4,"msgid":"m1","nick":"bob","target":"#c","text":"hi"}');
  assert.deepEqual([r.id, r.msgid, r.nick, r.target, r.text], [4, "m1", "bob", "#c", "hi"]);
  assert.equal(parseReminder("isupport:A=B"), null);
  assert.equal(parseReminder("reminder:{not json"), null);
  assert.equal(parseReminder('reminder:{"id":1}'), null);
});

test("nothing is found before anything is saved", () => {
  resetSaved();
  assert.equal(findSaved("n1", "m1"), null);
});
