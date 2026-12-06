import { test } from "node:test";
import assert from "node:assert/strict";
import { queueNickCheck, resolveNickCheck } from "../src/nickCheck.js";

test("replies match checks in order, per network", () => {
  const q = {};
  queueNickCheck(q, "n1", "Alice");
  queueNickCheck(q, "n1", "bob");
  queueNickCheck(q, "n2", "carol");
  assert.deepEqual(resolveNickCheck(q, "n1", "bob"), { nick: "Alice", online: false });
  assert.deepEqual(resolveNickCheck(q, "n1", "bob"), { nick: "bob", online: true });
  assert.equal(resolveNickCheck(q, "n1", ""), null);
  assert.deepEqual(resolveNickCheck(q, "n2", ""), { nick: "carol", online: false });
});

test("matching ignores case and handles several online nicks", () => {
  const q = {};
  queueNickCheck(q, "n1", "KoreeBot");
  assert.deepEqual(resolveNickCheck(q, "n1", "alice koreebot zed"), { nick: "KoreeBot", online: true });
});
