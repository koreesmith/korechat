import { test } from "node:test";
import assert from "node:assert/strict";
import { mentionsNick } from "../src/mentions.js";

test("matches the nick as a whole word, any case", () => {
  assert.ok(mentionsNick("koree: ping", "koree"));
  assert.ok(mentionsNick("hey Koree, you there?", "koree"));
  assert.ok(mentionsNick("thanks koree!", "koree"));
  assert.ok(mentionsNick("koree", "koree"));
});

test("does not match inside longer words or nicks", () => {
  assert.ok(!mentionsNick("koreecloud: hi", "koree"));
  assert.ok(!mentionsNick("the akoree thing", "koree"));
  assert.ok(!mentionsNick("koree_away left", "koree"));
  assert.ok(!mentionsNick("koree-bot is up", "koree"));
});

test("handles nicks with special characters", () => {
  assert.ok(mentionsNick("hi [bob]^ there", "[bob]^"));
  assert.ok(mentionsNick("a|b: yes", "a|b"));
  assert.ok(!mentionsNick("xa|b: yes", "a|b"));
});

test("empty input is never a mention", () => {
  assert.ok(!mentionsNick("", "koree"));
  assert.ok(!mentionsNick("hello", ""));
  assert.ok(!mentionsNick(undefined, "koree"));
});
