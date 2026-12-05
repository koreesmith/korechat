import { test } from "node:test";
import assert from "node:assert/strict";
import { THEMES } from "../src/themes.js";

const lum = h => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255)
    .map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test("every theme has the same keys as the dark one, so nothing renders undefined", () => {
  const keys = Object.keys(THEMES.dark).sort();
  for (const [name, t] of Object.entries(THEMES)) {
    assert.deepEqual(Object.keys(t).sort(), keys, `${name} differs from dark`);
    assert.equal(t.name, name, `${name} has the wrong name`);
    assert.ok(t.label, `${name} has no label`);
  }
});

test("Sepia is on the list under its own name", () => {
  assert.equal(THEMES.sepia.label, "Sepia");
  assert.ok(Object.keys(THEMES).includes("sepia"));
});

test("Sepia text and colours are readable (WCAG AA, 4.5 to 1) on every surface", () => {
  const T = THEMES.sepia;
  for (const surface of ["bg", "bgSide", "bgPanel", "bgInput"]) {
    for (const fg of ["text", "textBright", "textDim", "textFaint", "textMono", "accent", "green", "amber", "red"]) {
      const r = ratio(T[fg], T[surface]);
      assert.ok(r >= 4.5, `${fg} on ${surface} is only ${r.toFixed(2)}:1`);
    }
  }
});

test("Sepia is a light, warm theme", () => {
  const T = THEMES.sepia;
  assert.ok(lum(T.bg) > 0.7, "the background should be light");
  const [r, g, b] = [1, 3, 5].map(i => parseInt(T.bg.slice(i, i + 2), 16));
  assert.ok(r > g && g > b, "the background should lean warm (red above green above blue)");
});
