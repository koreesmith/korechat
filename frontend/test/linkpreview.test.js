import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.location = { protocol: "https:", host: "chat.test" };
const store = new Map();
globalThis.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
const { previewUrl, proxiedImage, previewsEnabled, setPreviewsEnabled } = await import("../src/linkPreview.js");

test("the first ordinary web link is chosen, without trailing punctuation", () => {
  assert.equal(previewUrl("look at https://example.org/a, it is good"), "https://example.org/a");
  assert.equal(previewUrl("(see https://example.org/x_(y).)"), "https://example.org/x_(y)");
  assert.equal(previewUrl("(see https://example.org/plain)"), "https://example.org/plain");
  assert.equal(previewUrl("no links here"), null);
  assert.equal(previewUrl(""), null);
  assert.equal(previewUrl(null), null);
});

test("pictures, snippets and our own pages get no card", () => {
  assert.equal(previewUrl("https://example.org/cat.png"), null);
  assert.equal(previewUrl("https://example.org/cat.JPG?x=1"), null);
  assert.equal(previewUrl("https://chat.test/snippets/abc123"), null);
  assert.equal(previewUrl("https://chat.test/uploads/a", "https://chat.test"), null);
  assert.equal(previewUrl("https://chat.test/uploads/a https://example.org/z", "https://chat.test"), "https://example.org/z");
});

test("outside pictures go through the server, our own do not", () => {
  assert.equal(proxiedImage("https://other.org/a.png"), "https://chat.test/api/v1/preview/image?url=https%3A%2F%2Fother.org%2Fa.png");
  assert.equal(proxiedImage("/uploads/a.png"), "/uploads/a.png");
  assert.equal(proxiedImage("https://chat.test/uploads/a.png", "https://chat.test"), "https://chat.test/uploads/a.png");
  assert.equal(proxiedImage("blob:abc"), "blob:abc");
  assert.equal(proxiedImage(""), "");
});

test("switching previews off loads pictures straight from their sites", () => {
  assert.equal(previewsEnabled(), true);
  setPreviewsEnabled(false);
  assert.equal(previewsEnabled(), false);
  assert.equal(proxiedImage("https://other.org/a.png"), "https://other.org/a.png");
  setPreviewsEnabled(true);
  assert.equal(previewsEnabled(), true);
});
