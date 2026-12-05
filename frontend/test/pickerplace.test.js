import { test } from "node:test";
import assert from "node:assert/strict";
import { pickerPlace } from "../src/emojiPlace.js";

const fits = (p, vw, vh) => p.top >= 8 && p.top + 360 <= vh - 8 && p.left >= 8 && p.left + p.width <= vw - 8;

test("the emoji panel opens below the button when there is room", () => {
  const p = pickerPlace({ top: 100, bottom: 130, right: 900 }, 1280, 900);
  assert.equal(p.top, 134);
  assert.ok(fits(p, 1280, 900));
});

test("near the bottom of the window it opens above the button", () => {
  const p = pickerPlace({ top: 700, bottom: 730, right: 900 }, 1280, 900);
  assert.equal(p.top, 700 - 360 - 4);
  assert.ok(fits(p, 1280, 900));
});

test("it stays on screen at the edges and in small windows", () => {
  assert.ok(fits(pickerPlace({ top: 400, bottom: 430, right: 40 }, 1280, 900), 1280, 900), "left edge");
  assert.ok(fits(pickerPlace({ top: 400, bottom: 430, right: 1275 }, 1280, 900), 1280, 900), "right edge");
  const phone = pickerPlace({ top: 500, bottom: 530, right: 380 }, 390, 844);
  assert.ok(phone.left >= 8 && phone.left + phone.width <= 382, "phone width");
  assert.equal(pickerPlace({ top: 100, bottom: 130, right: 300 }, 300, 300).top, 8, "never above the top");
});
