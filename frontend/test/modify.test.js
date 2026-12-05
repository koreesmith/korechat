import { test } from "node:test";
import assert from "node:assert/strict";
import { INIT, reducer } from "../src/state.js";

const withMsgs = msgs => ({ ...INIT, messages: { "n1::#c": msgs } });
const msgs = () => [
  { type: "message", id: "m1", msgid: "m1", nick: "Bob", text: "orignal" },
  { type: "message", id: "m2", msgid: "m2", nick: "carol", text: "other" },
];

test("the author's edit replaces the text and marks it", () => {
  const s = reducer(withMsgs(msgs()), { type: "MODIFY_MSG", netId: "n1", chan: "#c", msgid: "m1", nick: "bob", text: "original" });
  assert.equal(s.messages["n1::#c"][0].text, "original");
  assert.equal(s.messages["n1::#c"][0].edited, true);
  assert.equal(s.messages["n1::#c"][1].text, "other");
});

test("an edit by someone else, or of an unknown message, changes nothing", () => {
  const start = withMsgs(msgs());
  assert.equal(reducer(start, { type: "MODIFY_MSG", netId: "n1", chan: "#c", msgid: "m1", nick: "carol", text: "hijack" }), start);
  assert.equal(reducer(start, { type: "MODIFY_MSG", netId: "n1", chan: "#c", msgid: "zzz", nick: "bob", text: "x" }), start);
  assert.equal(reducer(start, { type: "MODIFY_MSG", netId: "n1", chan: "#other", msgid: "m1", nick: "bob", text: "x" }), start);
});

test("a deletion clears the text and keeps the place", () => {
  const s = reducer(withMsgs(msgs()), { type: "MODIFY_MSG", netId: "n1", chan: "#c", msgid: "m2", redact: true });
  assert.deepEqual([s.messages["n1::#c"].length, s.messages["n1::#c"][1].text, s.messages["n1::#c"][1].deleted], [2, "", true]);
});

test("capabilities are kept per network", () => {
  const s = reducer(INIT, { type: "SET_CAPS", netId: "n1", caps: ["message-tags"] });
  assert.deepEqual(s.caps, { n1: ["message-tags"] });
});
