import { test } from "node:test";
import assert from "node:assert/strict";
import { splitLines, commandLines, caretOnFirstLine, caretOnLastLine } from "../src/composer.js";

test("splitLines drops blanks and trailing space, and handles CRLF", () => {
  assert.deepEqual(splitLines("one\r\n\r\ntwo  \nthree\n\n"), ["one", "two", "three"]);
  assert.deepEqual(splitLines("single"), ["single"]);
  assert.deepEqual(splitLines("  \n "), []);
});

test("commandLines finds lines that would run as commands", () => {
  assert.deepEqual(commandLines(["hello", "/quit bye", " /not", "/me waves"]), ["/quit bye", "/me waves"]);
});

test("caret position decides whether arrows walk history", () => {
  const v = "line one\nline two\nline three";
  assert.ok(caretOnFirstLine(v, 0) && caretOnFirstLine(v, 8));
  assert.ok(!caretOnFirstLine(v, 9) && !caretOnFirstLine(v, v.length));
  assert.ok(caretOnLastLine(v, v.length) && caretOnLastLine(v, 18));
  assert.ok(!caretOnLastLine(v, 17) && !caretOnLastLine(v, 0));
  assert.ok(caretOnFirstLine("short", 3) && caretOnLastLine("short", 3));
});
