import { test } from "node:test";
import assert from "node:assert/strict";
import { pickAttachment, sizeText, MAX_UPLOAD_BYTES } from "../src/attach.js";

const f = (name, type, size = 1000) => ({ name, type, size });

test("the first picture is taken", () => {
  const r = pickAttachment([f("a.txt", "text/plain"), f("b.png", "image/png"), f("c.jpg", "image/jpeg")]);
  assert.equal(r.file.name, "b.png");
  assert.equal(r.extra, 2);
});

test("other files are explained, not ignored", () => {
  assert.match(pickAttachment([f("a.pdf", "application/pdf")]).error, /Only pictures/);
  assert.equal(pickAttachment([]).error, "");
});

test("too large is explained with the size", () => {
  assert.match(pickAttachment([f("big.png", "image/png", MAX_UPLOAD_BYTES + 1)]).error, /10 MB/);
});

test("HEIC photos are accepted whatever the browser calls them", () => {
  assert.ok(pickAttachment([f("IMG_1.HEIC", "")]).file);
  assert.ok(pickAttachment([f("x", "image/heic")]).file);
});

test("sizes read plainly", () => {
  assert.equal(sizeText(500), "500 B");
  assert.equal(sizeText(2048), "2 KB");
  assert.equal(sizeText(3 * 1048576), "3.0 MB");
});
