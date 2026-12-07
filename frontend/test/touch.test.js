import { test } from "node:test";
import assert from "node:assert/strict";
import { keyboardInset, standaloneGap, swipeAction, swipeIgnored, wantsActionTap } from "../src/touch.js";
import { installAdvice } from "../src/install.js";

test("the keyboard inset is how much of the bottom of the screen is covered", () => {
  assert.equal(keyboardInset(800, { height: 500, offsetTop: 0 }), 300);
  assert.equal(keyboardInset(800, { height: 500, offsetTop: 120 }), 180, "the page may be scrolled up while the keyboard is open");
  assert.equal(keyboardInset(800, { height: 800, offsetTop: 0 }), 0, "no keyboard");
});

test("the inset never depends on the window height being right, and never guesses", () => {
  assert.equal(keyboardInset(800, undefined), 0);
  assert.equal(keyboardInset(800, { height: 0 }), 0);
  assert.equal(keyboardInset(800, { height: 760, offsetTop: 0 }), 0, "a collapsing browser bar is not a keyboard");
  assert.equal(keyboardInset(600, { height: 900, offsetTop: 0 }), 0, "a visible area taller than the window is not a keyboard");
  // an app whose reported window height is short of the real screen: the visible
  // area is just as short, so nothing is taken off the bottom
  assert.equal(keyboardInset(780, { height: 780, offsetTop: 0 }), 0);
});

test("an installed iPhone app short by the status bar is stretched, nothing else is", () => {
  const phone = { standalone: true, innerWidth: 440, innerHeight: 894, screenHeight: 956, insetTop: 62 };
  assert.equal(standaloneGap(phone), 62, "the numbers reported by a real phone");
  assert.equal(standaloneGap({ ...phone, standalone: false }), 0, "a browser tab is never stretched");
  assert.equal(standaloneGap({ ...phone, innerWidth: 956, innerHeight: 440 }), 0, "landscape");
  assert.equal(standaloneGap({ ...phone, innerHeight: 956 }), 0, "nothing is missing");
  assert.equal(standaloneGap({ ...phone, innerHeight: 800 }), 0, "a shortfall bigger than the status bar is not ours to fill");
  assert.equal(standaloneGap({ ...phone, insetTop: 0 }), 0, "no status bar inset, no stretch");
  assert.equal(standaloneGap({ ...phone, innerHeight: 960 }), 0, "taller than the screen");
});

const sw = (x0, y0, x1, y1, ms = 200) => [{ x: x0, y: y0, t: 0 }, { x: x1, y: y1, t: ms }];

test("a swipe right from the left strip of the screen opens the menu", () => {
  assert.equal(swipeAction(...sw(10, 400, 150, 410), false), "open");
  assert.equal(swipeAction(...sw(45, 400, 150, 400), false), "open");
  assert.equal(swipeAction(...sw(110, 400, 200, 400), false), "open");
});

test("a swipe from the middle of the screen does not open the menu", () => {
  assert.equal(swipeAction(...sw(111, 400, 260, 400), false), null);
  assert.equal(swipeAction(...sw(200, 400, 330, 400), false), null);
});

test("a swipe left closes the menu, from anywhere", () => {
  assert.equal(swipeAction(...sw(250, 300, 120, 310), true), "close");
  assert.equal(swipeAction(...sw(100, 300, 60, 300), true), null, "too short");
});

test("scrolling, slow drags and short flicks are not swipes", () => {
  assert.equal(swipeAction(...sw(5, 300, 100, 500), false), null, "mostly vertical");
  assert.equal(swipeAction(...sw(5, 300, 200, 300, 1500), false), null, "too slow");
  assert.equal(swipeAction(...sw(5, 300, 40, 300), false), null, "too short");
  assert.equal(swipeAction(...sw(5, 300, 200, 300), true), null, "swiping right with the menu open does nothing");
  assert.equal(swipeAction(null, { x: 1, y: 1, t: 1 }, false), null);
});

const el = (tag, parent = null, extra = {}) => ({ nodeType: 1, tagName: tag, parentElement: parent, dataset: {}, getAttribute: () => null, isContentEditable: false, ...extra });

test("typing boxes and marked areas keep their own sideways movement", () => {
  const row = el("DIV");
  assert.equal(swipeIgnored(el("TEXTAREA", row)), true);
  assert.equal(swipeIgnored(el("INPUT", row)), true);
  assert.equal(swipeIgnored(el("SPAN", el("DIV", null, { dataset: { noSwipe: "" } }))), true);
  assert.equal(swipeIgnored(el("SPAN", row)), false);
  assert.equal(swipeIgnored(null), false);
});

test("tapping a message shows its actions, tapping what is inside it does not", () => {
  const row = el("DIV", null, { dataset: { mid: "1" } });
  assert.equal(wantsActionTap(el("SPAN", row)), true);
  assert.equal(wantsActionTap(el("A", row)), false);
  assert.equal(wantsActionTap(el("SPAN", el("A", row))), false);
  assert.equal(wantsActionTap(el("IMG", row)), false);
  assert.equal(wantsActionTap(el("BUTTON", row)), false);
  assert.equal(wantsActionTap(el("DIV", row, { getAttribute: n => (n === "role" ? "menuitem" : null) })), false);
  assert.equal(wantsActionTap(el("SPAN", row), "some selected words"), false);
  assert.equal(wantsActionTap(el("SPAN", row), "  "), true);
});

test("install advice follows what the browser can do", () => {
  assert.equal(installAdvice({ standalone: true }).kind, "installed");
  assert.equal(installAdvice({ canPrompt: true, ios: false }).kind, "prompt");
  assert.equal(installAdvice({ ios: true }).kind, "ios");
  assert.match(installAdvice({ ios: true }).text, /Add to Home Screen/);
  assert.equal(installAdvice({}).kind, "none");
  assert.match(installAdvice({}).text, /https/);
  assert.equal(installAdvice({ standalone: true, canPrompt: true }).kind, "installed");
});
