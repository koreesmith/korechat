import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSearch, toLogParams, groupResults, friendlyTime, describe, bodyText, snippet, sinceFor, addDays } from "../src/searchQuery.js";

const nets = [{ id: "n1", name: "Ameth" }, { id: "n2", name: "Libera.Chat" }];

test("shortcuts are pulled out and the rest is the text", () => {
  const p = parseSearch("mastodon update from:alice in:#dev on:libera after:2026-01-02", nets);
  assert.equal(p.text, "mastodon update");
  assert.equal(p.from, "alice");
  assert.equal(p.inWhere, "#dev");
  assert.equal(p.networkId, "n2");
  assert.equal(p.after, "2026-01-02");
  assert.deepEqual(p.chips.map(c => c.label), ["from alice", "in #dev", "on Libera.Chat", "after 2026-01-02"]);
});

test("a bad network or date is explained, not silently dropped", () => {
  const p = parseSearch("hi on:nowhere before:yesterday", nets);
  assert.equal(p.text, "hi");
  assert.equal(p.networkId, "");
  assert.equal(p.notes.length, 2);
  assert.match(p.notes[0], /nowhere/);
});

test("words that merely contain a colon stay in the text", () => {
  assert.equal(parseSearch("note: remember this", nets).text, "note: remember this");
  assert.equal(parseSearch("http://example.org", nets).text, "http://example.org");
});

test("log parameters match the shortcuts and the options", () => {
  const p = toLogParams(parseSearch("deploy from:bob in:#ops before:2026-03-10", nets), { mentions: true });
  assert.equal(p.get("search"), "deploy");
  assert.equal(p.get("nick"), "bob");
  assert.equal(p.get("channel"), "#ops");
  assert.equal(p.get("date_to"), "2026-03-09");
  assert.equal(p.get("chat_only"), "true");
  assert.equal(p.get("mentions"), "true");
  assert.equal(p.get("order"), "desc");
  const dm = toLogParams(parseSearch("in:alice", nets), { includeActivity: true });
  assert.equal(dm.get("conversation"), "alice");
  assert.equal(dm.get("chat_only"), null);
  const scoped = toLogParams(parseSearch("x", nets), { scope: { netId: "n1", chan: "#a" } });
  assert.equal(scoped.get("network_id"), "n1");
  assert.equal(scoped.get("channel"), "#a");
});

test("results group by conversation in first-seen order", () => {
  const g = groupResults([
    { network_id: "n1", network_name: "Ameth", channel: "#a", text: "1" },
    { network_id: "n1", network_name: "Ameth", channel: "", target: "bob", text: "2" },
    { network_id: "n1", network_name: "Ameth", channel: "#A", text: "3" },
    { network_id: "n1", network_name: "Ameth", channel: "", target: "", text: "4" },
  ]);
  assert.deepEqual(g.map(x => [x.label, x.entries.length]), [["#a", 2], ["Direct messages with bob", 1], ["Server messages", 1]]);
});

test("times read the way a person says them", () => {
  const now = new Date(2026, 3, 20, 12, 0);
  assert.equal(friendlyTime(new Date(2026, 3, 20, 15, 42).toISOString(), now), "Today 3:42 PM");
  assert.equal(friendlyTime(new Date(2026, 3, 19, 0, 5).toISOString(), now), "Yesterday 12:05 AM");
  assert.equal(friendlyTime(new Date(2026, 3, 17, 9, 0).toISOString(), now), "Friday 9:00 AM");
  assert.equal(friendlyTime(new Date(2026, 0, 3, 18, 30).toISOString(), now), "Jan 3, 2026 6:30 PM");
  assert.equal(friendlyTime("nonsense", now), "");
});

test("row types are described in plain words", () => {
  assert.equal(describe({ type: "PRIVMSG", text: "hi" }).label, "message");
  assert.equal(describe({ type: "PRIVMSG", text: "\u0001ACTION waves\u0001" }).label, "action");
  assert.equal(describe({ type: "JOIN" }).label, "joined");
  assert.equal(describe({ type: "KICK" }).label, "removed");
  assert.equal(bodyText({ nick: "bob", text: "\u0001ACTION waves\u0001" }), "bob waves");
  assert.equal(bodyText({ nick: "bob", text: "plain" }), "plain");
});

test("snippets mark matches and trim long lines", () => {
  const s = snippet("the Mastodon update finished", "mastodon");
  assert.deepEqual(s, [{ t: "the ", hit: false }, { t: "Mastodon", hit: true }, { t: " update finished", hit: false }]);
  const long = "x".repeat(300) + " needle " + "y".repeat(300);
  const c = snippet(long, "needle", 20);
  assert.ok(c[0].t.startsWith("…") && c.at(-1).t.endsWith("…"));
  assert.ok(c.some(p => p.hit && p.t === "needle"));
  assert.ok(c.map(p => p.t).join("").length < 80);
  assert.deepEqual(snippet("no query", ""), [{ t: "no query", hit: false }]);
  assert.equal(snippet("a.b (c)", "(c)").some(p => p.hit), true); // regex characters are literal
});

test("quick ranges and date arithmetic", () => {
  assert.equal(sinceFor("week", new Date("2026-04-20T12:00:00Z")), "2026-04-13");
  assert.equal(sinceFor("", new Date()), "");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
});
