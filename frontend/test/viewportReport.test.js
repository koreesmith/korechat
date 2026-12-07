import { test } from "node:test";
import assert from "node:assert/strict";
import { describeViewport } from "../src/viewportReport.js";

test("the viewport report names every number that places the message box", () => {
  const lines = describeViewport({
    innerWidth: 430, innerHeight: 760, screenWidth: 430, screenHeight: 932, dpr: 3,
    vvHeight: 760, vvOffsetTop: 0, kb: 0, insetTop: 59, insetBottom: 34, insetLeft: 0, insetRight: 0,
    root: { top: 0, bottom: 760, height: 760 }, inputbar: { top: 620, bottom: 748.5, height: 128.5 }, standalone: true, gap: 62,
  });
  const text = lines.join("\n");
  assert.match(text, /window: 430 x 760, screen: 430 x 932, pixel ratio 3/);
  assert.match(text, /visible area: height 760, offset 0, covered by a keyboard: 0/);
  assert.match(text, /safe areas: top 59, bottom 34/);
  assert.match(text, /message box: top 620, bottom 748.5, height 128.5/);
  assert.match(text, /installed app: yes, stretched to the screen by 62/);
});

test("missing pieces read n/a instead of failing", () => {
  const text = describeViewport({}).join("\n");
  assert.match(text, /app: n\/a/);
  assert.match(text, /visible area: height n\/a/);
  assert.match(text, /installed app: no/);
});
