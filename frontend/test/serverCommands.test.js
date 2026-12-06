import { test } from "node:test";
import assert from "node:assert/strict";
import { clonesProblem, numericText, passThrough } from "../src/serverCommands.js";
import { CMDS } from "../src/commands.js";

test("/clones takes a number of sessions or a nick, and optionally a server", () => {
  for (const ok of [["2"], ["Loser"], ["3", "hub.test.com"], ["bob", "irc.ameth.org"], ["sig11"], [], ["a[b]_c"], ["100000"], ["1"]]) {
    assert.equal(clonesProblem(ok), "", JSON.stringify(ok));
  }
});

test("/clones says what is wrong rather than sending something odd", () => {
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

test("a command we do not know goes to the server as typed, in capitals", () => {
  assert.deepEqual(passThrough("/speedtest", ""), { kind: "send", line: "SPEEDTEST" });
  assert.deepEqual(passThrough("/frobnicate", "one two:three"), { kind: "send", line: "FROBNICATE one two:three" });
  assert.deepEqual(passThrough("/rehash", "-tls"), { kind: "send", line: "REHASH -tls" });
  assert.equal(passThrough("/x1", "").kind, "send");
});

test("text that only looks like a command is a message", () => {
  assert.deepEqual(passThrough("/usr/bin/ls", "-l"), { kind: "message" });
  assert.deepEqual(passThrough("/etc/hosts", ""), { kind: "message" });
  assert.deepEqual(passThrough("//shrug", ""), { kind: "message" });
});

test("something that cannot be a command is refused as unknown, not posted", () => {
  for (const c of ["/", "/123", "/jion#chan", "/:)", "/-x", "/a".padEnd(40, "b")]) {
    const r = passThrough(c, "");
    assert.equal(r.kind, "refuse", c);
    assert.match(r.why, /^Unknown command: /);
  }
});

test("what KoreChat manages for you is never sent this way", () => {
  for (const c of ["/quit", "/PASS", "/user", "/cap", "/authenticate", "/ping", "/pong", "/webirc", "/proxy"]) {
    const r = passThrough(c.toLowerCase(), "x");
    assert.equal(r.kind, "refuse", c);
    assert.match(r.why, /\/raw/);
  }
});

test("commands that stop the server need /raw on purpose", () => {
  for (const c of ["/die", "/restart", "/Die"]) {
    const r = passThrough(c.toLowerCase(), "");
    assert.equal(r.kind, "refuse", c);
    assert.match(r.why, /would stop the server/);
    assert.match(r.why, /\/raw (DIE|RESTART)/);
  }
});

test("a line break, a control character or a very long line is refused", () => {
  assert.equal(passThrough("/frob", "a\r\nQUIT").kind, "refuse");
  assert.equal(passThrough("/frob", "a\nb").kind, "refuse");
  assert.equal(passThrough("/frob", "a\x00b").kind, "refuse");
});

test("the length limit sits exactly at 400 characters of the whole line", () => {
  assert.equal(passThrough("/frob", "x".repeat(395)).kind, "send"); // FROB + space + 395 = 400
  assert.equal(passThrough("/frob", "x".repeat(396)).kind, "refuse");
});

test("a 421 reply names the command it is about", () => {
  assert.equal(numericText(["koree", "FROBNICATE", "Unknown command"], "koree", "421"), "FROBNICATE: Unknown command");
  assert.equal(numericText(["koree", "Unknown command"], "koree", "421"), "Unknown command");
  assert.equal(numericText(["koree", "bad nick", "Unknown command"], "koree", "421"), "Unknown command");
  assert.equal(numericText(["koree", "sig11", "is using modes +iwxz"], "koree", "379"), "sig11 is using modes +iwxz");
});
