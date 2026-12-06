import { test } from "node:test";
import assert from "node:assert/strict";
import { indexReplies, quoteText, repliesLabel } from "../src/threads.js";

const m = (msgid, nick, text, replyTo = "") => ({ type: "message", msgid, nick, text, replyTo });

test("parents are found by message id and replies are counted", () => {
  const { byMsgid, replies } = indexReplies([
    m("a", "bob", "question"), m("b", "carol", "answer", "a"), m("c", "dave", "me too", "a"),
    { type: "system", msgid: "x", text: "joined" }, m("", "eve", "no id"), m("d", "bob", "thanks", "b"),
  ]);
  assert.equal(byMsgid.get("a").nick, "bob");
  assert.equal(byMsgid.has("x"), false, "only messages are indexed");
  assert.equal(replies.get("a"), 2);
  assert.equal(replies.get("b"), 1);
  assert.equal(replies.get("zzz"), undefined);
  assert.deepEqual(indexReplies(null).replies.size, 0);
});

test("quotes drop formatting, spell out actions and are cut", () => {
  assert.equal(quoteText("\x02bold\x02 and \x034red\x03 text"), "bold and red text");
  assert.equal(quoteText("\x01ACTION waves\x01"), "waves");
  assert.equal(quoteText("two\n lines   here"), "two lines here");
  assert.equal(quoteText("x".repeat(300), 10), "xxxxxxxxx…");
  assert.equal(quoteText(""), "");
  assert.equal(quoteText(undefined), "");
});

test("labels", () => {
  assert.equal(repliesLabel(1), "1 reply");
  assert.equal(repliesLabel(3), "3 replies");
});
