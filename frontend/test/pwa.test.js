import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const pub = p => new URL("../public/" + p, import.meta.url);
const manifest = JSON.parse(readFileSync(pub("manifest.json"), "utf8"));
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");

test("the manifest has what browsers need to offer installing", () => {
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.scope, "/");
  assert.ok(manifest.id && manifest.name && manifest.short_name);
  assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i);
  assert.match(manifest.background_color, /^#[0-9a-f]{6}$/i);
});

test("every icon in the manifest exists, with plain and maskable ones kept apart", () => {
  for (const i of manifest.icons) assert.ok(existsSync(pub(i.src.slice(1))), i.src + " is missing");
  const sizes = purpose => manifest.icons.filter(i => i.purpose === purpose && i.type === "image/png").map(i => i.sizes);
  assert.ok(sizes("any").includes("192x192") && sizes("any").includes("512x512"));
  assert.ok(sizes("maskable").includes("192x192") && sizes("maskable").includes("512x512"));
  assert.ok(!manifest.icons.some(i => /any.+maskable|maskable.+any/.test(i.purpose)), "a combined purpose gets cropped");
});

test("the page is set up for phones: notches, keyboard, home screen", () => {
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /env\(safe-area-inset-bottom\)/);
  assert.match(html, /rel="manifest"/);
  assert.match(html, /apple-mobile-web-app-capable/);
  assert.match(html, /\.kc-vscroll \{[^}]*overflow-x: hidden[^}]*overscroll-behavior-x: none[^}]*touch-action: pan-y pinch-zoom/, "lists that scroll up and down must not take a sideways drag");
  assert.match(html, /apple-mobile-web-app-status-bar-style" content="black"/, "an installed iPhone app that draws under the status bar is sized short of the screen");
  assert.match(html, /apple-touch-icon/);
  assert.match(html, /--kc-kb/);
  assert.match(html, /padding: env\(safe-area-inset-top\) env\(safe-area-inset-right\) 0 env\(safe-area-inset-left\)/, "the home bar space is left to the message box");
  assert.match(html, /#root \{ position: fixed/);
});

test("the page never unregisters the service worker, which would also drop push", () => {
  assert.doesNotMatch(html, /unregister\s*\(/);
  assert.match(html, /serviceWorker\.register\('\/sw\.js'/);
});
