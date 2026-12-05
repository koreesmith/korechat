import { test } from "node:test";
import assert from "node:assert/strict";
import { planUnread, cursorMicro, firstUnreadIndex, unreadSummary } from "../src/unread.js";

const isChan = s => /^[#&]/.test(s);

test("server counts map onto the windows the page has, ignoring case", () => {
  const plan = planUnread([
    { network_id: "n1", target: "#dev", name: "#Dev", count: 4, mentions: 1, first_cursor: "100.1" },
    { network_id: "n1", target: "bob", name: "Bob", count: 2, mentions: 0, first_cursor: "200.2" },
    { network_id: "n1", target: "#gone", name: "#gone", count: 9, first_cursor: "1.1" },
    { network_id: "n1", target: "carol", name: "Carol", count: 0 },
  ], ["n1::#dev", "n1::Bob"], isChan);
  assert.deepEqual(plan.counts, { "n1::#dev": 4, "n1::Bob": 2 });
  assert.deepEqual(plan.mentions, { "n1::#dev": 1, "n1::Bob": 0 });
  assert.equal(plan.first["n1::#dev"], "100.1");
  assert.deepEqual(plan.create, []);
});

test("a direct message with unread lines gets a window, a channel does not", () => {
  const plan = planUnread([
    { network_id: "n1", target: "dave", name: "Dave", count: 1, first_cursor: "5.1" },
    { network_id: "n1", target: "#new", name: "#new", count: 3, first_cursor: "6.1" },
  ], [], isChan);
  assert.deepEqual(plan.create, [{ netId: "n1", name: "Dave" }]);
  assert.deepEqual(Object.keys(plan.counts), ["n1::Dave"]);
});

test("the divider goes before the first line someone else wrote", () => {
  const t = s => `2026-04-18T10:00:${s}.000Z`;
  const msgs = [
    { nick: "bob", time: t("01"), type: "message" },
    { nick: "bob", time: t("02"), type: "message" },
    { nick: "me", time: t("03"), type: "message" },
    { nick: "bob", time: t("04"), type: "message" },
  ];
  const cur = `${Date.parse(t("04")) * 1000 + 250}.7`; // microseconds, a little past the millisecond
  assert.equal(firstUnreadIndex(msgs, cur, "me"), 3);
  assert.equal(firstUnreadIndex(msgs, `${Date.parse(t("02")) * 1000}.1`, "me"), 1);
  assert.equal(firstUnreadIndex(msgs, `${Date.parse(t("09")) * 1000}.1`, "me"), -1);
  assert.equal(firstUnreadIndex(msgs, "", "me"), -1);
  assert.equal(cursorMicro("123.4"), 123);
  assert.equal(cursorMicro("nope"), 0);
});

test("the banner wording", () => {
  assert.equal(unreadSummary(1, ""), "1 new message");
  assert.equal(unreadSummary(3, new Date(2026, 0, 2, 15, 42).toISOString()), "3 new messages since 3:42 PM");
  assert.equal(unreadSummary(2, "bad"), "2 new messages");
});
