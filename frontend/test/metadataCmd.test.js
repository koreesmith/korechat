import test from "node:test";
import assert from "node:assert/strict";
import { buildMetadata, metadataCap, expectMetadata, metadataWindow, metadataDone, formatMetadataReply, isMetadataNumeric } from "../src/metadataCmd.js";

const NEW = ["draft/metadata-2", "batch"];
const OLD = ["draft/metadata"];
const run = (text, acked = NEW, me = "koree") => {
  const words = text.split(/\s+/).filter(Boolean);
  return buildMetadata(words, text, me, acked);
};

test("which capability was agreed", () => {
  assert.equal(metadataCap(NEW), "draft/metadata-2");
  assert.equal(metadataCap(OLD), "draft/metadata");
  assert.equal(metadataCap(["draft/metadata", "draft/metadata-2"]), "draft/metadata-2");
  assert.equal(metadataCap(["batch"]), "");
  assert.equal(metadataCap(undefined), "");
});

test("without the capability nothing is sent", () => {
  assert.match(run("list", ["batch"]).error, /did not agree/);
  assert.equal(run("list", []).line, undefined);
});

test("no arguments says what is on and how to use it", () => {
  assert.match(run("", NEW).info, /draft\/metadata-2/);
  assert.match(run("", OLD).info, /\(draft\/metadata\)/);
});

test("the target defaults to you, or * for subscriptions", () => {
  assert.equal(run("list").line, "METADATA koree LIST");
  assert.equal(run("clear").line, "METADATA koree CLEAR");
  assert.equal(run("sync").line, "METADATA koree SYNC");
  assert.equal(run("get avatar url").line, "METADATA koree GET avatar url");
  assert.equal(run("sub avatar").line, "METADATA * SUB avatar");
  assert.equal(run("unsub avatar").line, "METADATA * UNSUB avatar");
  assert.equal(run("subs").line, "METADATA * SUBS");
});

test("a target can be given first, and may be a channel", () => {
  assert.equal(run("alice list").line, "METADATA alice LIST");
  assert.equal(run("#chat get topic").line, "METADATA #chat GET topic");
  assert.equal(run("* subs").line, "METADATA * SUBS");
  assert.match(run("alice sub avatar").error, /target must be \*/);
});

test("set keeps the whole value, spaces included, and no value removes the key", () => {
  assert.equal(run("set avatar https://x.org/a.png").line, "METADATA koree SET avatar :https://x.org/a.png");
  assert.equal(run("alice set status away for lunch").line, "METADATA alice SET status :away for lunch");
  assert.equal(run("set status").line, "METADATA koree SET status");
  assert.equal(run("SET Status   padded  ").line, "METADATA koree SET Status :padded");
});

test("a key or sub name is not sent when it is wrong", () => {
  assert.match(run("get").error, /at least one key/);
  assert.match(run("set").error, /needs a key/);
  assert.match(run("get bad!key").error, /not a valid key/);
  assert.match(run("set bad!key v").error, /not a valid key/);
  assert.match(run("list extra").error, /takes no keys/);
  assert.match(run("alice frob").error, /Unknown metadata command/);
  assert.match(run("al!ce list").error, /not a nick or channel/);
});

test("it never sends a line break or a very long line", () => {
  const w = ["set", "k", "a"];
  assert.match(buildMetadata(w, "set k a\r\nQUIT", "koree", NEW).error, /control character/);
  assert.match(run("set k " + "x".repeat(500)).error, /too long/);
});

test("without a known nick the default target is refused, an explicit one is fine", () => {
  assert.match(run("list", NEW, "").error, /nick is not known/);
  assert.equal(run("list", NEW, "").error !== undefined && run("bob list", NEW, "").line, "METADATA bob LIST");
});

test("answers are shown only for a few seconds after asking, in the window used", () => {
  expectMetadata("n1", "#chat", 1000);
  assert.equal(metadataWindow("n1", 5000), "#chat");
  assert.equal(metadataWindow("n2", 5000), null);
  assert.equal(metadataWindow("n1", 1000 + 13000), null);
  expectMetadata("n1", "*status*", 1000);
  metadataDone("n1");
  assert.equal(metadataWindow("n1", 1500), null);
});

test("replies read plainly", () => {
  assert.equal(formatMetadataReply("761", ["koree", "koree", "avatar", "*", "https://x/a.png"]), "koree avatar = https://x/a.png");
  assert.equal(formatMetadataReply("761", ["koree", "bob", "status", "visible", "away"]), "bob status [visible] = away");
  assert.equal(formatMetadataReply("METADATA", ["bob", "avatar", "*", "https://x/b.png"]), "bob avatar = https://x/b.png");
  assert.equal(formatMetadataReply("METADATA", ["bob", "avatar", "*", ""]), "bob avatar = (no value)");
  assert.equal(formatMetadataReply("762", ["koree", "end of metadata"]), "End of metadata");
  assert.equal(formatMetadataReply("762", ["koree"]), "End of metadata.");
  assert.equal(formatMetadataReply("FAIL", ["METADATA", "KEY_INVALID", "bad key", "Key is not valid"]), "Refused: KEY_INVALID bad key: Key is not valid");
  assert.match(formatMetadataReply("766", ["koree", "koree", "avatar", "key not set"]), /Not set \(koree avatar\): key not set/);
  assert.match(formatMetadataReply("769", ["koree", "bob", "avatar", "permission denied"]), /may not change that key/);
  assert.equal(formatMetadataReply("PRIVMSG", ["a", "b"]), null);
  assert.equal(formatMetadataReply("761", ["koree"]), null);
});

test("which numerics are metadata ones", () => {
  for (const n of ["760", "761", "762", "770", "775"]) assert.ok(isMetadataNumeric(n), n);
  for (const n of ["001", "353", "759", "776", "7611"]) assert.ok(!isMetadataNumeric(n), n);
});
