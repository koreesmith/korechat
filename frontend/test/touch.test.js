import { test } from "node:test";
import assert from "node:assert/strict";
import { appHeight, swipeAction, swipeIgnored, wantsActionTap } from "../src/touch.js";
import { installAdvice } from "../src/install.js";

test("the app is as tall as what is visible above the keyboard", () => {
  assert.equal(appHeight(800, { height: 500, offsetTop: 0 }), 500);
  assert.equal(appHeight(800, { height: 500, offsetTop: 120 }), 620);
  assert.equal(appHeight(800, { height: 800, offsetTop: 0 }), 800);
  assert.equal(appHeight(800, undefined), 800);
  assert.equal(appHeight(800, { height: 0 }), 800);
  assert.equal(appHeight(600, { height: 900, offsetTop: 0 }), 600, "never taller than the window");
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
