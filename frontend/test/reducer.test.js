import { test } from "node:test";
import assert from "node:assert/strict";
import { INIT, reducer, CHAN_KEY } from "../src/state.js";

const k = CHAN_KEY("n1", "#a");
const msg = (id, text = "hello") => ({ type: "message", nick: "bob", text, time: new Date().toISOString(), id });
const base = () => ({
  ...INIT, activeNet: "n1", activeChan: { n1: "#b" },
  channels: { [k]: { topic: "" } }, networks: { n1: { id: "n1" } }, networkOrder: ["n1"],
  replaying: new Set(),
});
const add = (s, m, mention) => reducer(s, { type: "ADD_MSG", netId: "n1", chan: "#a", msg: m, mention });

test("an unread line without a mention counts as unread only", () => {
  const s = add(base(), msg("1"), false);
  assert.equal(s.unread[k], 1);
  assert.equal(s.mentions[k] || 0, 0);
});

test("a mention counts as both unread and mention", () => {
  let s = add(base(), msg("1", "koree: one"), true);
  s = add(s, msg("2", "just chat"), false);
  s = add(s, msg("3", "koree: two"), true);
  assert.equal(s.unread[k], 3);
  assert.equal(s.mentions[k], 2);
});

test("replayed history never counts", () => {
  const s0 = { ...base(), replaying: new Set(["n1"]) };
  const s = add(s0, msg("1"), true);
  assert.equal(s.unread[k] || 0, 0);
  assert.equal(s.mentions[k] || 0, 0);
});

test("the open window never accumulates", () => {
  const s0 = { ...base(), activeChan: { n1: "#a" } };
  const s = add(s0, msg("1"), true);
  assert.equal(s.unread[k], 0);
  assert.equal(s.mentions[k], 0);
});

test("opening a window clears unread and mentions", () => {
  let s = add(base(), msg("1"), true);
  s = reducer(s, { type: "CLEAR_UNREAD", netId: "n1", chan: "#a" });
  assert.equal(s.unread[k], 0);
  assert.equal(s.mentions[k], 0);
});
