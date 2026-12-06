import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const SRC = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");

// Runs the real service worker file against a fake worker scope.
function load({ windows = [] } = {}) {
  const handlers = {};
  const shown = [];
  const state = { windows, opened: [], focused: [], posted: [] };
  const clientsApi = {
    matchAll: async () => state.windows.map(w => ({
      url: w.url, visibilityState: w.visibilityState || "visible",
      focus: async () => state.focused.push(w.url), postMessage: m => state.posted.push({ to: w.url, m }),
    })),
    claim: async () => {},
    openWindow: async u => state.opened.push(u),
  };
  const self = {
    addEventListener: (t, f) => { handlers[t] = f; },
    location: { origin: "https://chat.example.test" },
    skipWaiting: () => {},
    clients: clientsApi,
    registration: { showNotification: async (title, opts) => { shown.push({ title, opts }); } },
  };
  new Function("self", "clients", "caches", "fetch", SRC)(self, clientsApi, { keys: async () => [], delete: async () => {}, open: async () => ({ put() {} }), match: async () => undefined }, async () => ({}));
  const fire = async (type, ev) => {
    let p;
    handlers[type]({ ...ev, waitUntil: x => { p = x; } });
    await p;
  };
  const push = (payload, raw) => fire("push", { data: raw !== undefined ? { json() { throw new Error("bad"); }, text: () => raw } : { json: () => payload } });
  const click = d => {
    const closed = [];
    return fire("notificationclick", { notification: { data: d, close: () => closed.push(1) } }).then(() => closed.length);
  };
  return { shown, state, push, click, handlers };
}

test("a mention is shown when no page is in front", async () => {
  const w = load();
  await w.push({ title: "#go", body: "bob mentioned you", tag: "kc-n1-#go", net: "n1", window: "#go", kind: "mention" });
  assert.equal(w.shown.length, 1);
  assert.equal(w.shown[0].title, "#go");
  assert.equal(w.shown[0].opts.body, "bob mentioned you");
  assert.equal(w.shown[0].opts.tag, "kc-n1-#go");
  assert.deepEqual(w.shown[0].opts.data, { net: "n1", window: "#go", kind: "mention" });
});

test("a page that is in front shows the message itself, so no notification", async () => {
  const w = load({ windows: [{ url: "https://chat.example.test/", visibilityState: "visible" }] });
  await w.push({ title: "bob", body: "x", kind: "dm" });
  assert.equal(w.shown.length, 0);
});

test("a page that is open but hidden still gets the notification", async () => {
  const w = load({ windows: [{ url: "https://chat.example.test/", visibilityState: "hidden" }] });
  await w.push({ title: "bob", body: "x", kind: "dm" });
  assert.equal(w.shown.length, 1);
});

test("a test notification always shows", async () => {
  const w = load({ windows: [{ url: "https://chat.example.test/", visibilityState: "visible" }] });
  await w.push({ title: "KoreChat", body: "Push notifications are working on this device.", kind: "test" });
  assert.equal(w.shown.length, 1);
});

test("odd payloads cannot break it or smuggle in long text", async () => {
  const w = load();
  await w.push({ title: "x".repeat(500), body: "y".repeat(5000), tag: 5, net: {}, window: 7 });
  assert.equal(w.shown[0].title.length, 100);
  assert.equal(w.shown[0].opts.body.length, 300);
  assert.equal(w.shown[0].opts.tag, undefined);
  assert.deepEqual(w.shown[0].opts.data, { net: "", window: "", kind: "" });
  await w.push(null, "plain text");
  assert.equal(w.shown[1].opts.body, "plain text");
  await w.push({});
  assert.equal(w.shown[2].title, "KoreChat");
});

test("clicking focuses an open page and tells it which window to show", async () => {
  const w = load({ windows: [{ url: "https://chat.example.test/" }] });
  const closed = await w.click({ net: "n1", window: "#go" });
  assert.equal(closed, 1, "the notification was not closed");
  assert.deepEqual(w.state.posted, [{ to: "https://chat.example.test/", m: { type: "kc-open", net: "n1", window: "#go" } }]);
  assert.equal(w.state.focused.length, 1);
  assert.equal(w.state.opened.length, 0);
});

test("clicking with no page open starts one at the right window", async () => {
  const w = load();
  await w.click({ net: "n1", window: "#go" });
  assert.deepEqual(w.state.opened, ["/?open=" + encodeURIComponent("n1\n#go")]);
  const w2 = load();
  await w2.click({});
  assert.deepEqual(w2.state.opened, ["/"]);
});

test("clicking ignores pages from other sites", async () => {
  const w = load({ windows: [{ url: "https://evil.example.test/" }, { url: "https://chat.example.test.evil.example/" }, { url: "not a url" }] });
  await w.click({ net: "n1", window: "#go" });
  assert.equal(w.state.focused.length, 0);
  assert.equal(w.state.opened.length, 1);
});
