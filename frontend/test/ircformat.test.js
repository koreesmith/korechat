import { test } from "node:test";
import assert from "node:assert/strict";
import { toIrc, toggleMark, parseFormat, hasFormat, cssFor, colorOf } from "../src/ircFormat.js";

test("markers that hug a word become codes", () => {
  assert.equal(toIrc("this is *bold* text"), "this is \x02bold\x02 text");
  assert.equal(toIrc("an _italic phrase_ here"), "an \x1Ditalic phrase\x1D here");
  assert.equal(toIrc("~gone~ now"), "\x1Egone\x1E now");
  assert.equal(toIrc("run `ls -la` please"), "run \x11ls -la\x11 please");
  assert.equal(toIrc("*bold* at start and (_it_) in parens"), "\x02bold\x02 at start and (\x1Dit\x1D) in parens");
  assert.equal(toIrc("*done*."), "\x02done\x02.");
});

test("ordinary text with the same characters is left alone", () => {
  for (const t of ["2*3*4", "snake_case_name", "cd ~ and ~", "a * b * c", "~/bin and ~/lib", "https://x.org/a_b_c", "* leading star", "just_one_", "price: *", "1 * 2"]) {
    assert.equal(toIrc(t), t, t);
  }
});

test("toggling a marker around a selection", () => {
  assert.deepEqual(toggleMark("hello world", 6, 11, "*"), { text: "hello *world*", start: 7, end: 12 });
  assert.deepEqual(toggleMark("hello *world*", 7, 12, "*"), { text: "hello world", start: 6, end: 11 });
  assert.deepEqual(toggleMark("hi", 2, 2, "_"), { text: "hi__", start: 3, end: 3 });
});

test("control codes read back into styled runs", () => {
  const runs = parseFormat("plain \x02bold \x1Dboth\x02 italic\x0F gone");
  assert.deepEqual(runs.map(r => r.text), ["plain ", "bold ", "both", " italic", " gone"]);
  assert.deepEqual(runs.map(r => [!!r.style.bold, !!r.style.italic]), [[false, false], [true, false], [true, true], [false, true], [false, false]]);
  assert.ok(hasFormat("a\x02b") && !hasFormat("plain"));
});

test("colours: foreground, background, reset by a bare code", () => {
  const runs = parseFormat("\x034red \x034,2on blue\x03 plain");
  assert.equal(runs[0].style.fg, 4);
  assert.equal(runs[1].style.bg, 2);
  assert.equal(runs[2].style.fg, undefined);
  assert.equal(colorOf(4), "#ff0000");
  assert.equal(colorOf(99), "");
  assert.equal(cssFor({ bold: true, strike: true, underline: true }).textDecoration, "underline line-through");
  assert.equal(cssFor({ fg: 4 }).color, "#ff0000");
});

test("digits after a colour code are not swallowed when there is no colour", () => {
  assert.deepEqual(parseFormat("a\x03 12").map(r => r.text), ["a", " 12"]);
});

test("stray control characters are dropped, not drawn as boxes", () => {
  const text = (s) => parseFormat(s).map(r => r.text).join("");
  assert.equal(text("a\x04b\x05c\x7Fd"), "abcd");
  assert.equal(text("\x00\x01\x08ok"), "ok");
  assert.equal(text("keeps\ttabs and\nnewlines"), "keeps\ttabs and\nnewlines");
  assert.equal(text("x\x0By\x0Cz"), "xyz");
});

test("a line with only a stray control character still counts as needing cleaning", () => {
  assert.equal(hasFormat("plain"), false);
  assert.equal(hasFormat("a\x04b"), true);
  assert.equal(hasFormat("tab\there\nnew line"), false);
  assert.equal(hasFormat("\x02bold\x02"), true);
});

test("styles still work around stray characters", () => {
  const runs = parseFormat("\x02Syntax:\x02 \x04CLONES");
  assert.deepEqual(runs.map(r => [r.text, !!r.style.bold]), [["Syntax:", true], [" CLONES", false]]);
});
