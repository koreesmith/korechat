import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMetadataLine, cleanAvatarURL, setExternalAvatar, externalAvatar, setExternalAvatarsEnabled, setNetworkAvatars } from "../src/avatars.js";

test("metadata lines for avatars are read", () => {
  assert.deepEqual(parseMetadataLine(":s METADATA Alice avatar * :https://e.org/a/{size}.png"), { nick: "alice", url: "https://e.org/a/128.png" });
  assert.deepEqual(parseMetadataLine("@time=x :s 761 me bob avatar * :https://e.org/b.png"), { nick: "bob", url: "https://e.org/b.png" });
  assert.deepEqual(parseMetadataLine(":s METADATA carol avatar *"), { nick: "carol", url: "" });
  assert.equal(parseMetadataLine(":s METADATA * avatar * :https://e.org/me.png"), null);
  assert.equal(parseMetadataLine(":s METADATA #c avatar * :https://e.org/c.png"), null);
  assert.equal(parseMetadataLine(":s METADATA dan website * :https://e.org"), null);
  assert.equal(parseMetadataLine(":s PRIVMSG #a :hi"), null);
});

test("only plain https addresses are accepted", () => {
  assert.equal(cleanAvatarURL("javascript:alert(1)"), "");
  assert.equal(cleanAvatarURL("http://e.org/a.png"), "");
  assert.equal(cleanAvatarURL("https://u:p@e.org/a.png"), "");
  assert.equal(cleanAvatarURL("data:image/png;base64,AAAA"), "");
  assert.equal(cleanAvatarURL("https://e.org/a.png"), "https://e.org/a.png");
});

test("the privacy switch hides external avatars", () => {
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  setNetworkAvatars("n1", { Eve: "https://e.org/e.png", bad: "http://x/y.png" });
  assert.equal(externalAvatar("n1", "eve"), "https://e.org/e.png");
  assert.equal(externalAvatar("n1", "bad"), "");
  assert.equal(externalAvatar("n2", "eve"), "");
  setExternalAvatar("n1", "Frank", "https://e.org/f.png");
  assert.equal(externalAvatar("n1", "FRANK"), "https://e.org/f.png");
  setExternalAvatar("n1", "frank", "");
  assert.equal(externalAvatar("n1", "frank"), "");
  setExternalAvatar("n1", "late", "https://e.org/l.png");
  setNetworkAvatars("n1", { eve: "https://e.org/e2.png" });
  assert.equal(externalAvatar("n1", "late"), "https://e.org/l.png"); // not wiped by the snapshot
  assert.equal(externalAvatar("n1", "eve"), "https://e.org/e2.png");
  setExternalAvatarsEnabled(false);
  assert.equal(externalAvatar("n1", "eve"), "");
  setExternalAvatarsEnabled(true);
});
