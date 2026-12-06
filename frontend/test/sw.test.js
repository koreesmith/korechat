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

// ── The cached shell ─────────────────────────────────────────────────────────

function shell({ network } = {}) {
  const store = new Map();
  const key = r => (typeof r === "string" ? new URL(r, "https://chat.example.test").pathname + "" : new URL(r.url).pathname);
  const cache = {
    match: async r => store.get(key(r))?.clone(),
    // Like the real one: putting a response reads its body, so it cannot be cloned afterwards.
    put: async (r, res) => { const body = await res.text(); store.set(key(r), new Response(body, { headers: res.headers })); },
    keys: async () => [...store.keys()].map(p => ({ url: "https://chat.example.test" + p })),
    delete: async r => store.delete(key(r)),
  };
  const calls = [];
  const caches = { open: async () => cache, keys: async () => ["old-cache", "korechat-shell-v3"], delete: async k => { deleted.push(k); } };
  const deleted = [];
  const fetchFn = async req => {
    const url = typeof req === "string" ? req : req.url;
    calls.push(new URL(url).pathname);
    return network(new URL(url).pathname);
  };
  const handlers = {};
  const self = {
    addEventListener: (t, f) => { handlers[t] = f; },
    location: { origin: "https://chat.example.test" },
    skipWaiting: () => {}, clients: { claim: async () => {}, matchAll: async () => [] },
  };
  new Function("self", "clients", "caches", "fetch", "Response", SRC.replace("const SHELL_WAIT = 2500;", "const SHELL_WAIT = 30;"))(self, self.clients, caches, fetchFn, Response);
  const request = (path, mode = "cors", method = "GET", headers = {}) => ({
    url: "https://chat.example.test" + path, method, mode, headers: new Headers(headers),
  });
  const ask = async (path, mode, method, headers) => {
    let p;
    handlers.fetch({ request: request(path, mode, method, headers), respondWith: x => { p = x; } });
    return p === undefined ? undefined : await p;
  };
  return { ask, calls, store, deleted, activate: async () => { let p; handlers.activate({ waitUntil: x => { p = x; } }); await p; } };
}

const html = assets => new Response(`<html>${assets.map(a => `<script src="${a}"></script>`).join("")}</html>`, { headers: { "content-type": "text/html" } });

test("app files with a hash are kept and then served without the network", async () => {
  let up = true;
  const s = shell({ network: p => { if (!up) throw new Error("offline"); return new Response("js of " + p); } });
  const first = await s.ask("/assets/app-abc123.js");
  assert.equal(await first.text(), "js of /assets/app-abc123.js");
  await new Promise(r => setTimeout(r, 20));
  up = false;
  assert.equal(await (await s.ask("/assets/app-abc123.js")).text(), "js of /assets/app-abc123.js");
  assert.equal(s.calls.length, 1, "the second request went to the network");
});

test("the page comes from the network when it is there, and from the last visit when it is not", async () => {
  let up = true, version = 1;
  const s = shell({ network: () => { if (!up) throw new Error("offline"); return html(["/assets/app-v" + version + ".js"]); } });
  assert.match(await (await s.ask("/", "navigate")).text(), /app-v1/);
  version = 2;
  assert.match(await (await s.ask("/", "navigate")).text(), /app-v2/, "a new deploy must show on the next open");
  up = false;
  assert.match(await (await s.ask("/", "navigate")).text(), /app-v2/, "offline opens the saved page");
});

test("a slow network opens the saved page instead of making you wait", async () => {
  let slow = false;
  const s = shell({ network: () => (slow ? new Promise(r => setTimeout(() => r(html(["/assets/slow.js"])), 400)) : html(["/assets/fast.js"])) });
  await s.ask("/", "navigate");
  slow = true;
  const t = Date.now();
  const res = await s.ask("/", "navigate");
  assert.match(await res.text(), /fast\.js/);
  assert.ok(Date.now() - t < 300, "waited for the slow network");
});

test("with nothing saved and no network, the first open fails rather than inventing a page", async () => {
  const s = shell({ network: () => { throw new Error("offline"); } });
  const res = await s.ask("/", "navigate");
  assert.equal(res.type, "error");
});

test("messages and people's files are never cached or handled", async () => {
  const s = shell({ network: p => new Response("live " + p) });
  for (const p of ["/api/v1/networks", "/api/v1/messages?x=1", "/ws", "/avatars/a.png", "/uploads/x.png", "/snippets/s.txt", "/health"]) {
    assert.equal(await s.ask(p), undefined, p + " was intercepted");
  }
  assert.equal(await s.ask("/api/v1/x", "navigate"), undefined);
  assert.deepEqual([...s.store.keys()], []);
  assert.equal(s.calls.length, 0);
});

test("only plain GETs are handled", async () => {
  const s = shell({ network: p => new Response("x") });
  assert.equal(await s.ask("/assets/a.js", "cors", "POST"), undefined);
  assert.equal(await s.ask("/assets/a.js", "cors", "GET", { range: "bytes=0-9" }), undefined);
  assert.equal(await s.ask("/somewhere/else.txt"), undefined, "unlisted files are not kept");
});

test("files a newer page no longer uses are dropped, so the cache does not grow", async () => {
  let page = ["/assets/a-1.js", "/assets/b-1.css"];
  const s = shell({ network: p => (p.startsWith("/assets/") ? new Response("file") : html(page)) });
  await s.ask("/", "navigate");
  await s.ask("/assets/a-1.js"); await s.ask("/assets/b-1.css");
  page = ["/assets/a-2.js", "/assets/b-1.css"];
  await s.ask("/", "navigate");
  await new Promise(r => setTimeout(r, 20));
  const kept = [...s.store.keys()].filter(k => k.startsWith("/assets/")).sort();
  assert.deepEqual(kept, ["/assets/b-1.css"]);
});

test("icons and the manifest are kept for offline use", async () => {
  let up = true;
  const s = shell({ network: p => { if (!up) throw new Error("offline"); return new Response("i " + p); } });
  await s.ask("/icons/icon-192.png"); await s.ask("/manifest.json");
  await new Promise(r => setTimeout(r, 20)); // the copy is written in the background
  up = false;
  assert.equal(await (await s.ask("/icons/icon-192.png")).text(), "i /icons/icon-192.png");
  assert.equal(await (await s.ask("/manifest.json")).text(), "i /manifest.json");
});

test("a new version clears out what an older one left behind", async () => {
  const s = shell({ network: () => new Response("x") });
  await s.activate();
  assert.deepEqual(s.deleted, ["old-cache"]);
});
