import { test } from "node:test";
import assert from "node:assert/strict";
import { awayHours, wasAway, awayFor, groupPlaces, placeLines, digestHeadline, countLabel } from "../src/digest.js";

test("the away setting falls back to a few hours and can be turned off", () => {
  assert.equal(awayHours(null), 3);
  assert.equal(awayHours(""), 3);
  assert.equal(awayHours("0"), 0);
  assert.equal(awayHours("8"), 8);
  assert.equal(awayHours("7"), 3);
  assert.equal(awayHours("abc"), 3);
});

test("away means gone for at least the chosen time; a new device is not away", () => {
  const now = Date.UTC(2026, 11, 7, 12);
  const h = n => n * 3600000;
  assert.equal(wasAway(now - h(4), now, 3), true);
  assert.equal(wasAway(now - h(3), now, 3), true);
  assert.equal(wasAway(now - h(2), now, 3), false);
  assert.equal(wasAway(now - h(40), now, 0), false);
  assert.equal(wasAway(0, now, 3), false);
});

test("how long was I away reads naturally", () => {
  const now = Date.UTC(2026, 11, 7, 12);
  assert.equal(awayFor(now - 35 * 60000, now), "35 minutes");
  assert.equal(awayFor(now - 3600000, now), "1 hour");
  assert.equal(awayFor(now - 10 * 3600000, now), "10 hours");
  assert.equal(awayFor(now - 50 * 3600000, now), "2 days");
});

const P = (kind, name, o = {}) => ({ kind, name, network_id: "n1", target: name.toLowerCase(), network_name: "Libera", count: 1, mentions: 0, replies: 0, ...o });

test("places are grouped under headings in the server's order", () => {
  const g = groupPlaces([P("mention", "#a"), P("mention", "#b"), P("dm", "bob"), P("channel", "#c"), P("channel", "#d")]);
  assert.deepEqual(g.map(x => [x.title, x.places.length]), [["Mentions and replies", 2], ["Direct messages", 1], ["Busiest channels", 2]]);
  assert.deepEqual(groupPlaces([]), []);
  assert.deepEqual(groupPlaces(null), []);
});

test("a place shows its mention lines, else its newest line, never blank ones", () => {
  assert.deepEqual(placeLines(P("mention", "#a", { lines: [{ nick: "e", text: "hi alice" }], latest: { nick: "z", text: "later" } })), [{ nick: "e", text: "hi alice" }]);
  assert.deepEqual(placeLines(P("channel", "#a", { latest: { nick: "z", text: "later" } })), [{ nick: "z", text: "later" }]);
  assert.deepEqual(placeLines(P("channel", "#a", { latest: { nick: "z", text: "" } })), []);
  assert.deepEqual(placeLines(P("channel", "#a")), []);
});

test("counts read in words", () => {
  assert.equal(digestHeadline([P("dm", "a", { count: 2 }), P("channel", "#b", { count: 10 })], 2), "12 new in 2 places");
  assert.equal(digestHeadline([P("dm", "a", { count: 1 })], 1), "1 new in 1 place");
  assert.equal(digestHeadline([P("dm", "a", { count: 1 })], 14), "1 new in 14 places");
  assert.equal(countLabel(P("mention", "#a", { count: 5, mentions: 1 })), "1 mention");
  assert.equal(countLabel(P("mention", "#a", { count: 5, mentions: 2, replies: 1 })), "2 mentions, 1 reply");
  assert.equal(countLabel(P("channel", "#a", { count: 14 })), "14 new");
  assert.equal(countLabel(P("dm", "bob", { count: 3, mentions: 3 })), "3 new");
});
