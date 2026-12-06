import { test } from "node:test";
import assert from "node:assert/strict";
import { describeCaps, reactionNotice } from "../src/capsReport.js";

test("with message-tags enabled, /caps says reactions are sent and where else to look", () => {
  const l = describeCaps(["message-tags", "echo-message", "sasl=PLAIN", "some-vendor-cap"], ["message-tags", "echo-message"]);
  assert.match(l[0], /offered 4 capabilities; 2 enabled/);
  assert.equal(l[1], "Enabled: echo-message, message-tags");
  assert.ok(l.some(x => /Offered but not used by KoreChat: sasl=PLAIN, some-vendor-cap/.test(x)));
  assert.ok(l.some(x => /message-tags is enabled/.test(x) && /not passing the \+draft\/react tag/.test(x)));
  assert.ok(!l.some(x => /NOT enabled/.test(x)));
});

test("with message-tags missing, /caps says so plainly", () => {
  const l = describeCaps(["echo-message"], ["echo-message"]);
  assert.ok(l.some(x => /message-tags is NOT enabled/.test(x)));
  assert.ok(l.some(x => /Not enabled here: message-tags.*not offered by the server/.test(x)));
});

test("offered but not enabled is told apart from not offered at all", () => {
  const l = describeCaps(["message-tags", "draft/chathistory"], ["message-tags"]);
  const line = l.find(x => x.startsWith("Not enabled here"));
  assert.match(line, /draft\/chathistory/);
  assert.match(line, /not offered by the server/); // echo-message and redaction are missing from the offer
});

test("before anything has arrived, /caps says to reconnect", () => {
  assert.match(describeCaps([], [])[0], /reconnect/);
});

test("a single capability reads correctly", () => {
  assert.match(describeCaps(["message-tags"], ["message-tags"])[0], /offered 1 capability; 1 enabled/);
});

test("reactions warn only when the list is known and lacks message-tags", () => {
  assert.equal(reactionNotice([]), "", "no warning while the list has not arrived");
  assert.equal(reactionNotice(["message-tags"]), "");
  assert.equal(reactionNotice(["message-tags", "echo-message"]), "");
  assert.match(reactionNotice(["echo-message"]), /not sent to anyone/);
});
