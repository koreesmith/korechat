import { test } from "node:test";
import assert from "node:assert/strict";
import { clonesProblem, numericText } from "../src/serverCommands.js";
import { CMDS } from "../src/commands.js";

test("/clones takes a number of sessions or a nick, and optionally a server", () => {
  for (const ok of [["2"], ["Loser"], ["3", "hub.test.com"], ["bob", "irc.ameth.org"], ["sig11"], ["a[b]_c"], ["100000"], ["1"]]) {
    assert.equal(clonesProblem(ok), "", JSON.stringify(ok));
  }
});

test("/clones says what is wrong rather than sending something odd", () => {
  assert.match(clonesProblem([]), /^Usage: \/clones/);
  assert.match(clonesProblem(["1", "2", "3"]), /^Usage: \/clones/);
  assert.match(clonesProblem(["0"]), /between 1 and 100000/);
  assert.match(clonesProblem(["100001"]), /between 1 and 100000/);
  assert.match(clonesProblem(["#channel"]), /not a nick/);
  assert.match(clonesProblem(["a,b"]), /not a nick/);
  assert.match(clonesProblem(["bob*"]), /not a nick/);
  assert.match(clonesProblem(["x".repeat(65)]), /not a nick/);
  assert.match(clonesProblem(["bob", "hub test"]), /Usage/); // two words after the nick
  assert.match(clonesProblem(["2", "bad\x00server"]), /not a server/);
  assert.match(clonesProblem(["2", "evil;QUIT"]), /not a server/);
  assert.match(clonesProblem(["bob\x01"]), /not a nick/);
});

test("both commands are listed in /help", () => {
  assert.match(CMDS["/clones"], /clones/);
  assert.match(CMDS["/plainusers"], /plainusers/i);
});

test("a reply about a person gets that person put back in front", () => {
  assert.equal(numericText(["me", "sig11", "is using modes +iwxz"], "me"), "sig11 is using modes +iwxz");
  assert.equal(numericText(["me", "sig11", "is connecting from *@helmsley.irccloud.com 5.254.36.58"], "me"), "sig11 is connecting from *@helmsley.irccloud.com 5.254.36.58");
  assert.equal(numericText(["me", "sig11", "US", "is connecting from"], "me"), "sig11 is connecting from");
});

test("other replies are left exactly as they were", () => {
  assert.equal(numericText(["me", "End of /WHOIS list."], "me"), "End of /WHOIS list.");
  assert.equal(numericText(["me", "bob", "Cannot join channel"], "me"), "Cannot join channel", "does not say 'is'");
  assert.equal(numericText(["me", "me", "is using modes +i"], "me"), "is using modes +i", "about yourself");
  assert.equal(numericText(["me", "*", "is something"], "me"), "is something");
  assert.equal(numericText(["is using modes"], "me"), "is using modes", "too few parameters");
  assert.equal(numericText(["me", "two words", "is x"], "me"), "is x");
  assert.equal(numericText([], "me"), "");
  assert.equal(numericText(["me", "bob", "Isolated"], "me"), "Isolated");
});
