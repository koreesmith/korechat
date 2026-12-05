import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildIndex, searchEmoji, shortcodeAt, applyEmoji, insertAt, replaceShortcodes } from "../src/emoji.js";

const read = p => JSON.parse(readFileSync(new URL(`../node_modules/emojibase-data/en/${p}`, import.meta.url)));
const index = buildIndex(read("compact.json"), read("shortcodes/github.json"));

test("the dataset loads and skips the skin tone components", () => {
  assert.ok(index.length > 1500);
  assert.ok(index.every(e => e.char && e.group !== 2));
});

test("search ranks the exact shortcode first, then names and tags", () => {
  assert.equal(searchEmoji(index, "smile")[0].char, "😄");
  assert.equal(searchEmoji(index, ":tada")[0].char, "🎉");
  assert.ok(searchEmoji(index, "thumbs").some(e => e.char === "👍"));
  assert.ok(searchEmoji(index, "fire").some(e => e.char === "🔥"));
  assert.ok(searchEmoji(index, "happy").length > 3, "tags and names are searched too");
  assert.deepEqual(searchEmoji(index, ""), []);
  assert.deepEqual(searchEmoji(index, "zzzzqqqq"), []);
  assert.ok(searchEmoji(index, "a", 5).length <= 5);
});

test("a shortcode is recognised only where one is being typed", () => {
  assert.deepEqual(shortcodeAt("hello :sm", 9), { start: 6, query: "sm" });
  assert.deepEqual(shortcodeAt(":tada", 5), { start: 0, query: "tada" });
  assert.equal(shortcodeAt("meet at 10:30", 13), null);
  assert.equal(shortcodeAt("https://example.org", 18), null);
  assert.equal(shortcodeAt("hi :s", 5), null, "one character is too few");
  assert.equal(shortcodeAt("hello :sm there", 15), null, "caret past a finished word");
  assert.deepEqual(shortcodeAt("a :sm and more", 5), { start: 2, query: "sm" });
});

test("choosing replaces the typed query; the picker inserts at the caret", () => {
  assert.deepEqual(applyEmoji("hello :sm", 9, 6, "😄"), { text: "hello 😄 ", caret: 9 });
  assert.deepEqual(applyEmoji("a :sm b", 5, 2, "😄"), { text: "a 😄  b", caret: 5 });
  assert.deepEqual(insertAt("ab", 1, "🎉"), { text: "a🎉b", caret: 3 });
});

test("written-out shortcodes become emoji, unknown ones stay", () => {
  assert.equal(replaceShortcodes("nice :tada:", index), "nice 🎉");
  assert.equal(replaceShortcodes(":smile: and :+1:!", index), "😄 and 👍!");
  assert.equal(replaceShortcodes("keep :notathing: here", index), "keep :notathing: here");
  assert.equal(replaceShortcodes("time 10:30:45 stays", index), "time 10:30:45 stays");
  assert.equal(replaceShortcodes("no colons", index), "no colons");
});
