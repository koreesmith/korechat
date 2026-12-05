import { test } from "node:test";
import assert from "node:assert/strict";

const store = new Map();
globalThis.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
const { setTyping, clearTyping, typersIn, typingText, resetTyping, createTypingSender, sendTypingEnabled, setSendTypingEnabled } = await import("../src/typing.js");

test("someone typing shows for a few seconds, then lapses", () => {
  resetTyping();
  setTyping("n1", "#c", "bob", "active", 1000);
  assert.deepEqual(typersIn("n1", "#c", 2000), ["bob"]);
  assert.deepEqual(typersIn("n1", "#C", 2000), ["bob"], "window names ignore case");
  assert.deepEqual(typersIn("n1", "#c", 8000), [], "after 6 seconds without an update");
  assert.deepEqual(typersIn("n2", "#c", 2000), []);
});

test("done, and a message arriving, clear them at once", () => {
  resetTyping();
  setTyping("n1", "#c", "bob", "active", 1000);
  setTyping("n1", "#c", "carol", "active", 1000);
  setTyping("n1", "#c", "Bob", "done", 1500);
  assert.deepEqual(typersIn("n1", "#c", 2000), ["carol"]);
  clearTyping("n1", "#c", "carol");
  assert.deepEqual(typersIn("n1", "#c", 2000), []);
  setTyping("n1", "#c", "bob", "nonsense", 1000);
  assert.deepEqual(typersIn("n1", "#c", 1500), [], "an unknown state is ignored");
});

test("paused lasts longer than active", () => {
  resetTyping();
  setTyping("n1", "#c", "bob", "paused", 0);
  assert.deepEqual(typersIn("n1", "#c", 20000), ["bob"]);
  assert.deepEqual(typersIn("n1", "#c", 31000), []);
});

test("wording", () => {
  assert.equal(typingText([]), "");
  assert.equal(typingText(["a"]), "a is typing…");
  assert.equal(typingText(["a", "b"]), "a and b are typing…");
  assert.equal(typingText(["a", "b", "c"]), "a, b and c are typing…");
  assert.equal(typingText(["a", "b", "c", "d"]), "Several people are typing…");
});

function harness() {
  let t = 0, timers = [];
  const sent = [];
  const sender = createTypingSender({
    send: s => sent.push(s), now: () => t,
    setT: (fn, ms) => { const h = { fn, at: t + ms }; timers.push(h); return h; },
    clearT: h => { timers = timers.filter(x => x !== h); },
  });
  const advance = ms => {
    t += ms;
    for (const h of timers.filter(x => x.at <= t)) { timers = timers.filter(x => x !== h); h.fn(); }
  };
  return { sender, sent, advance };
}

test("sending: active at most every 3 seconds, paused after 5 quiet, done on send", () => {
  const { sender, sent, advance } = harness();
  sender.input("h"); sender.input("he"); sender.input("hel");
  assert.deepEqual(sent, ["active"], "keystrokes in a burst send once");
  advance(3500); sender.input("hell");
  assert.deepEqual(sent, ["active", "active"], "a refresh after 3 seconds");
  advance(5000);
  assert.deepEqual(sent, ["active", "active", "paused"]);
  sender.stop();
  assert.deepEqual(sent, ["active", "active", "paused", "done"]);
  sender.stop();
  assert.equal(sent.length, 4, "stopping twice says nothing more");
});

test("emptying the box, or typing a command, says done and nothing else", () => {
  const { sender, sent } = harness();
  sender.input("hi"); sender.input("");
  assert.deepEqual(sent, ["active", "done"]);
  sender.input("/join #x");
  assert.deepEqual(sent, ["active", "done"], "commands are never announced");
  sender.input("   ");
  assert.deepEqual(sent, ["active", "done"]);
});

test("the setting defaults to on and can be turned off", () => {
  assert.equal(sendTypingEnabled(), true);
  setSendTypingEnabled(false);
  assert.equal(sendTypingEnabled(), false);
  setSendTypingEnabled(true);
  assert.equal(sendTypingEnabled(), true);
});
