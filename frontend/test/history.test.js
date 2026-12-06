import { test } from "node:test";
import assert from "node:assert/strict";
import { navigate, pushEntry, mergeEntries, isSensitiveInput, HISTORY_CAP } from "../src/history.js";

const fresh = { idx: -1, draft: "" };

test("up walks from newest to oldest and stops at the oldest", () => {
  const e = ["c", "b", "a"];
  let r = navigate(e, fresh, "up", "");
  assert.equal(r.value, "c");
  r = navigate(e, r.state, "up", "c");
  assert.equal(r.value, "b");
  r = navigate(e, r.state, "up", "b");
  assert.equal(r.value, "a");
  r = navigate(e, r.state, "up", "a");
  assert.equal(r.value, "a");
});

test("down walks back and returns the half typed line", () => {
  const e = ["c", "b", "a"];
  let r = navigate(e, fresh, "up", "half typed");
  r = navigate(e, r.state, "up", "c");
  r = navigate(e, r.state, "down", "b");
  assert.equal(r.value, "c");
  r = navigate(e, r.state, "down", "c");
  assert.equal(r.value, "half typed");
  assert.equal(r.state.idx, -1);
  r = navigate(e, r.state, "down", "half typed");
  assert.equal(r.value, null);
});

test("an empty history leaves the box alone", () => {
  assert.equal(navigate([], fresh, "up", "typing").value, null);
});

test("pushEntry puts the newest first, skips repeats, and caps", () => {
  let e = [];
  e = pushEntry(e, "one");
  e = pushEntry(e, "one");
  e = pushEntry(e, "two");
  e = pushEntry(e, "  ");
  assert.deepEqual(e, ["two", "one"]);
  for (let i = 0; i < HISTORY_CAP + 10; i++) e = pushEntry(e, "l" + i);
  assert.equal(e.length, HISTORY_CAP);
  assert.equal(e[0], "l" + (HISTORY_CAP + 9));
});

test("mergeEntries keeps lines typed before the server answered, without doubling", () => {
  assert.deepEqual(mergeEntries(["new"], ["new", "old1", "old2"]), ["new", "old1", "old2"]);
  assert.deepEqual(mergeEntries(["new"], ["old1"]), ["new", "old1"]);
  assert.deepEqual(mergeEntries([], ["a", "b"]), ["a", "b"]);
});

test("credentials are recognised like the server does", () => {
  for (const [t, x] of [
    ["#c", "/msg NickServ identify pw"], ["#c", "/ns identify pw"], ["#c", "/oper a b"], ["#c", "/pass pw"],
    ["#c", "/quote PRIVMSG NickServ :identify pw"], ["NickServ", "identify pw"], ["#c", "/query Q auth a b"],
  ]) assert.ok(isSensitiveInput(t, x), `${t} ${x}`);
  for (const [t, x] of [
    ["#c", "hello"], ["#c", "/me waves"], ["#c", "/msg bob hi"], ["ChanServ", "op #c"], ["#c", "/msg ChanServ op #c"],
  ]) assert.ok(!isSensitiveInput(t, x), `${t} ${x}`);
});

import { redactInput } from "../src/history.js";

test("services lines are stored with their secrets hidden", () => {
  const cases = [
    ["identify hunter2", "identify [hidden]"],
    ["/msg NickServ identify alice hunter2", "/msg NickServ identify [hidden]"],
    ["register hunter2 me@example.org", "register [hidden]"],
    ["set password hunter2", "set password [hidden]"],
    ["/ns ghost alice hunter2", "/ns ghost [hidden]"],
    ["help", "help"],
    ["info alice", "info [hidden]"],
    ["/msg NickServ something odd", "/msg NickServ [hidden]"],
    ["identify [hidden]", "identify [hidden]"],
  ];
  for (const [input, want] of cases) {
    const got = redactInput(input);
    assert.equal(got, want, input);
    assert.ok(!/hunter2|me@example/.test(got), "leaked: " + got);
  }
});
