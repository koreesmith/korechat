import { test } from "node:test";
import assert from "node:assert/strict";
import { assetsIn, isStale, watchForUpdate, runningAssets } from "../src/updateCheck.js";

const page = (js, css) => `<script type="module" crossorigin src="/assets/${js}"></script><link rel="stylesheet" href="/assets/${css}">`;

test("the hashed files a page uses are listed", () => {
  assert.deepEqual(assetsIn(page("index-AAA.js", "index-BBB.css")), ["/assets/index-AAA.js", "/assets/index-BBB.css"]);
  assert.deepEqual(assetsIn(""), []);
  assert.deepEqual(assetsIn(undefined), []);
  assert.deepEqual(assetsIn("<p>see /assets/ and /assets/x.png</p>"), []);
});

test("the running page's files come from its script and stylesheet tags", () => {
  const els = (sel) => sel.startsWith("script") ? [{ getAttribute: () => "/assets/index-AAA.js" }] : [{ getAttribute: () => "/assets/index-BBB.css" }];
  assert.deepEqual(runningAssets({ querySelectorAll: els }), ["/assets/index-AAA.js", "/assets/index-BBB.css"]);
});

test("a new file means a new version, and missing information never does", () => {
  const mine = ["/assets/index-AAA.js", "/assets/index-BBB.css"];
  assert.equal(isStale(mine, ["/assets/index-AAA.js", "/assets/index-BBB.css"]), false);
  assert.equal(isStale(mine, ["/assets/index-ZZZ.js", "/assets/index-BBB.css"]), true);
  assert.equal(isStale(mine, ["/assets/index-AAA.js", "/assets/index-NEW.css"]), true);
  assert.equal(isStale(mine, []), false); // an error page or empty reply
  assert.equal(isStale([], ["/assets/index-ZZZ.js"]), false); // a dev server has no hashed files
});

function rig({ html, running = ["/assets/index-AAA.js", "/assets/x.css"] }) {
  const listeners = {}, timers = [], told = [];
  let clock = 0, reply = html, calls = 0;
  const doc = { visibilityState: "visible", addEventListener: (t, f) => { listeners[t] = f; }, removeEventListener: (t) => { delete listeners[t]; } };
  const stop = watchForUpdate({
    running, doc, now: () => clock, every: 3600000, gap: 60000,
    fetchPage: async () => { calls++; if (reply instanceof Error) throw reply; return reply; },
    onStale: () => told.push(clock),
    setTimer: (f) => { timers.push(f); return timers.length; }, clearTimer: () => {},
  });
  return { doc, listeners, timers, told, stop, tick: async () => { await new Promise(r => setImmediate(r)); },
    set clock(v) { clock = v; }, set reply(v) { reply = v; }, get calls() { return calls; } };
}

test("a newer build is announced once, and checking stops after that", async () => {
  const r = rig({ html: page("index-NEW.js", "x.css") });
  await r.tick();
  assert.equal(r.told.length, 1);
  r.clock = 999999; await r.listeners.visibilitychange(); await r.tick();
  assert.equal(r.told.length, 1);
  assert.equal(r.calls, 1);
});

test("the same build says nothing; it is checked when the tab returns and on the hourly timer", async () => {
  const r = rig({ html: page("index-AAA.js", "x.css") });
  await r.tick();
  assert.equal(r.told.length, 0);
  r.clock = 30000; await r.listeners.visibilitychange(); await r.tick();
  assert.equal(r.calls, 1, "a return within a minute is not checked again");
  r.clock = 90000; await r.listeners.visibilitychange(); await r.tick();
  assert.equal(r.calls, 2);
  r.doc.visibilityState = "hidden"; r.clock = 200000; await r.listeners.visibilitychange(); await r.tick();
  assert.equal(r.calls, 2, "a hidden tab is not checked");
  r.reply = page("index-NEW.js", "x.css"); r.clock = 4000000; await r.timers[0](); await r.tick();
  assert.equal(r.told.length, 1);
});

test("being offline is not an update, and the next look still happens", async () => {
  const r = rig({ html: new Error("offline") });
  await r.tick();
  assert.equal(r.told.length, 0);
  r.reply = page("index-NEW.js", "x.css"); r.clock = 100000; await r.listeners.visibilitychange(); await r.tick();
  assert.equal(r.told.length, 1);
});

test("stopping removes the listener", async () => {
  const r = rig({ html: page("index-AAA.js", "x.css") });
  r.stop();
  assert.equal(r.listeners.visibilitychange, undefined);
});
