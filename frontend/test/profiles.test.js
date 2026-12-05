import { test } from "node:test";
import assert from "node:assert/strict";
import { startProfile, wantsProfile, resolveProfile, failProfile, idleText, parseWhoisChannels, PROFILE_TIMEOUT_MS } from "../src/profiles.js";

test("a card claims a WHOIS until it is answered", () => {
  assert.equal(wantsProfile("n1", "Alice"), false);
  startProfile("n1", "Alice");
  assert.equal(wantsProfile("n1", "alice"), true);
  assert.equal(wantsProfile("n2", "alice"), false);
  resolveProfile("n1", "ALICE", { nick: "Alice" });
  assert.equal(wantsProfile("n1", "alice"), false);
});

test("a nick that does not exist ends the wait", () => {
  startProfile("n1", "ghost");
  failProfile("n1", "ghost");
  assert.equal(wantsProfile("n1", "ghost"), false);
  assert.ok(PROFILE_TIMEOUT_MS > 0);
});

test("idle time reads like a person says it", () => {
  assert.equal(idleText(5), "Active just now");
  assert.equal(idleText(60), "Idle for 1 minute");
  assert.equal(idleText(300), "Idle for 5 minutes");
  assert.equal(idleText(7800), "Idle for 2 hours 10 minutes");
  assert.equal(idleText(7200), "Idle for 2 hours");
  assert.equal(idleText(200000), "Idle for 2 days 7 hours");
  assert.equal(idleText("x"), "");
});

test("whois channels keep the role prefix", () => {
  assert.deepEqual(parseWhoisChannels("#a @#b +#c ~&#d"), [
    { name: "#a", prefix: "" }, { name: "#b", prefix: "@" }, { name: "#c", prefix: "+" }, { name: "#d", prefix: "~&" }]);
  assert.deepEqual(parseWhoisChannels(""), []);
});
