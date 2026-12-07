import { test } from "node:test";
import assert from "node:assert/strict";
import { toIrc, toggleStyle, activeStyles, marksToIrc, stripMarks, deleteRange, STYLES, parseFormat, hasFormat, cssFor, colorOf } from "../src/ircFormat.js";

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

const B = STYLES.bold.mark, I = STYLES.italic.mark, S = STYLES.strike.mark;

test("a style button with nothing selected starts the style at the caret, and again stops it", () => {
  const on = toggleStyle("hello ", 6, 6, "bold");
  assert.deepEqual(on, { text: "hello " + B, start: 7, end: 7 });
  assert.equal(activeStyles(on.text, on.start).bold, true);
  const typed = on.text + "world";
  const off = toggleStyle(typed, typed.length, typed.length, "bold");
  assert.equal(off.text, "hello " + B + "world" + B);
  assert.equal(activeStyles(off.text, off.start).bold, false);
  assert.equal(marksToIrc(off.text), "hello \x02world\x02");
});

test("a style button with a selection styles it, and takes it off again", () => {
  const r = toggleStyle("make this loud", 5, 9, "italic");
  assert.deepEqual(r, { text: "make " + I + "this" + I + " loud", start: 6, end: 10 });
  assert.deepEqual(toggleStyle(r.text, r.start, r.end, "italic"), { text: "make this loud", start: 5, end: 9 });
});

test("styles are independent and tracked at the caret", () => {
  const text = B + "a" + I + "b" + B + "c" + I + "d";
  const at = n => activeStyles(text, n);
  assert.deepEqual([at(0).bold, at(0).italic], [false, false]);
  assert.deepEqual([at(2).bold, at(2).italic], [true, false]);
  assert.deepEqual([at(4).bold, at(4).italic], [true, true]);
  assert.deepEqual([at(6).bold, at(6).italic], [false, true]);
  assert.deepEqual([at(8).bold, at(8).italic], [false, false]);
  assert.equal(activeStyles("x" + S + "y", 3).strike, true);
});

test("the invisible characters become codes when sent, and never leave stray ones", () => {
  assert.equal(marksToIrc("a " + B + "b" + B + " " + S + "c" + S), "a \x02b\x02 \x1Ec\x1E");
  assert.equal(marksToIrc("x" + B + B + "y"), "xy", "an empty pair is dropped");
  assert.equal(marksToIrc("x" + B + "y"), "x\x02y\x02", "a style left on is closed");
  assert.equal(stripMarks("a" + B + "b" + I + S), "ab");
  assert.equal(marksToIrc("plain"), "plain");
});

test("backspace and delete do not stop on a character nobody can see", () => {
  const t = "ab" + B + I;
  assert.deepEqual(deleteRange(t, 4, "Backspace"), { from: 1, to: 4 });
  assert.equal(deleteRange("ab", 2, "Backspace"), null);
  assert.equal(deleteRange(B + "x", 0, "Backspace"), null);
  assert.deepEqual(deleteRange("a" + B + "bc", 1, "Delete"), { from: 1, to: 3 });
  assert.equal(deleteRange("abc", 1, "Delete"), null);
  assert.deepEqual(deleteRange(B + "x", 0, "Backspace") , null);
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
