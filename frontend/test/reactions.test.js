import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.location = { protocol: "https:", host: "chat.test" };
const { addReaction, removeReaction, reactionsFor, applyReactionTags, mine, reactionLine, clearReactions } = await import("../src/reactions.js");

test("reactions group by emoji, in the order first used, and repeats change nothing", () => {
  clearReactions();
  addReaction("n1", "m1", "bob", "🎉");
  addReaction("n1", "m1", "carol", "👍");
  addReaction("n1", "m1", "dave", "🎉");
  addReaction("n1", "m1", "BOB", "🎉"); // same person, other case
  assert.deepEqual(reactionsFor("n1", "m1").map(r => [r.emoji, r.nicks]), [["🎉", ["bob", "dave"]], ["👍", ["carol"]]]);
});

test("the same snapshot is returned until something changes", () => {
  clearReactions();
  addReaction("n1", "m1", "bob", "🎉");
  const a = reactionsFor("n1", "m1");
  assert.equal(reactionsFor("n1", "m1"), a);
  addReaction("n1", "m1", "bob", "🎉");
  assert.equal(reactionsFor("n1", "m1"), a, "a repeat must not look like a change");
  addReaction("n1", "m1", "carol", "🎉");
  assert.notEqual(reactionsFor("n1", "m1"), a);
});

test("taking one back removes the emoji once nobody is left", () => {
  clearReactions();
  addReaction("n1", "m1", "bob", "🎉");
  addReaction("n1", "m1", "carol", "🎉");
  removeReaction("n1", "m1", "Bob", "🎉");
  assert.deepEqual(reactionsFor("n1", "m1").map(r => r.nicks), [["carol"]]);
  removeReaction("n1", "m1", "carol", "🎉");
  assert.deepEqual([...reactionsFor("n1", "m1")], []);
  removeReaction("n1", "m1", "carol", "🎉"); // nothing to remove: no error
});

test("networks and messages are kept apart", () => {
  clearReactions();
  addReaction("n1", "m1", "bob", "🎉");
  assert.equal(reactionsFor("n2", "m1").length, 0);
  assert.equal(reactionsFor("n1", "m2").length, 0);
});

test("TAGMSG tags become reactions, other tags are left", () => {
  clearReactions();
  assert.equal(applyReactionTags("n1", "bob", { "+draft/react": "🎉", "+draft/reply": "m1" }), true);
  assert.equal(reactionsFor("n1", "m1").length, 1);
  assert.equal(applyReactionTags("n1", "bob", { "+draft/unreact": "🎉", "+draft/reply": "m1" }), true);
  assert.equal(reactionsFor("n1", "m1").length, 0);
  assert.equal(applyReactionTags("n1", "bob", { "+typing": "active" }), false);
  assert.equal(applyReactionTags("n1", "bob", { "+draft/react": "🎉" }), false, "no parent message");
});

test("knowing and sending one's own", () => {
  clearReactions();
  addReaction("n1", "m1", "Alice", "🎉");
  assert.equal(mine(reactionsFor("n1", "m1"), "🎉", "alice"), true);
  assert.equal(mine(reactionsFor("n1", "m1"), "👍", "alice"), false);
  assert.equal(reactionLine("#c", "m1", "🎉", false), "@+draft/react=🎉;+draft/reply=m1 TAGMSG #c");
  assert.equal(reactionLine("bob", "m1", "🎉", true), "@+draft/unreact=🎉;+draft/reply=m1 TAGMSG bob");
});
