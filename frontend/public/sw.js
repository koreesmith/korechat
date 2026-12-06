// KoreChat service worker: installable app, a cached shell so it opens
// quickly, and push notifications (below).
//
// What is cached, and what never is:
// * /assets/* have a hash in their name, so a file never changes and is kept
//   (cache first). Old ones are dropped when a new page lists different files.
// * The page itself (index.html) is fetched from the network first, so a
//   deploy shows up on the next open; only when the network is slow (over
//   SHELL_WAIT ms) or gone does the copy from the last visit open instead.
// * Icons and the manifest are kept for offline use.
// * Nothing under /api/, /ws, /avatars, /uploads or /snippets is ever cached:
//   messages and people's files always come from the server, never from here.
const SHELL = "korechat-shell-v3";
const SHELL_WAIT = 2500;
const NEVER = ["/api/", "/ws", "/avatars/", "/uploads/", "/snippets/", "/health"];

self.addEventListener("install", e => {
  e.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== SHELL).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Files a page asks for under /assets/, read from its html.
const assetsIn = html => Array.from(new Set((html.match(/\/assets\/[A-Za-z0-9._-]+/g) || [])));

async function prune(html) {
  const keep = new Set(assetsIn(html));
  const c = await caches.open(SHELL);
  for (const req of await c.keys()) {
    const p = new URL(req.url).pathname;
    if (p.startsWith("/assets/") && !keep.has(p)) await c.delete(req);
  }
}

async function page(req) {
  const c = await caches.open(SHELL);
  const fromNetwork = fetch(req).then(res => {
    if (res.ok && (res.headers.get("content-type") || "").includes("text/html")) {
      // Each use of a body needs its own copy, made before any of them is read.
      const toKeep = res.clone(), toRead = res.clone();
      c.put("/index.html", toKeep).catch(() => {});
      toRead.text().then(prune).catch(() => {});
    }
    return res;
  });
  fromNetwork.catch(() => {});
  const slow = new Promise(resolve => setTimeout(resolve, SHELL_WAIT, null));
  try {
    const first = await Promise.race([fromNetwork, slow]);
    if (first) return first;
    // The network is slow: open the saved copy if there is one, else keep waiting.
    return (await c.match("/index.html")) || fromNetwork;
  } catch {
    return (await c.match("/index.html")) || Response.error();
  }
}

async function asset(req) {
  const c = await caches.open(SHELL);
  const hit = await c.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) c.put(req, res.clone()).catch(() => {});
  return res;
}

async function small(req) {
  const c = await caches.open(SHELL);
  try {
    const res = await fetch(req);
    if (res.ok) c.put(req, res.clone()).catch(() => {});
    return res;
  } catch {
    return (await c.match(req)) || Response.error();
  }
}

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Pictures and files hosted elsewhere go straight to the browser.
  if (url.origin !== self.location.origin) return;
  if (NEVER.some(p => url.pathname.startsWith(p))) return;
  if (req.headers.has("range")) return;

  if (req.mode === "navigate") return e.respondWith(page(req));
  if (url.pathname.startsWith("/assets/")) return e.respondWith(asset(req));
  if (url.pathname.startsWith("/icons/") || url.pathname === "/manifest.json") return e.respondWith(small(req));
  // Anything else (fonts, test pages) is not kept.
});

const sameOrigin = u => { try { return new URL(u).origin === self.location.origin; } catch { return false; } };

// A push from the server: show it. The server decides what is worth sending
// and keeps the text out unless the person asked for it. The payload is short:
// { title, body, tag, net, window, kind }.
self.addEventListener("push", e => {
  let p = {};
  try { p = e.data ? e.data.json() : {}; } catch { p = { title: "KoreChat", body: e.data ? e.data.text() : "" }; }
  const title = typeof p.title === "string" && p.title ? p.title.slice(0, 100) : "KoreChat";
  const opts = {
    body: typeof p.body === "string" ? p.body.slice(0, 300) : "",
    tag: typeof p.tag === "string" ? p.tag.slice(0, 120) : undefined,
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    data: { net: typeof p.net === "string" ? p.net : "", window: typeof p.window === "string" ? p.window : "", kind: p.kind || "" },
    renotify: !!p.tag,
  };
  // A page that is in front already shows the message itself.
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
      if (p.kind !== "test" && list.some(c => c.visibilityState === "visible")) return;
      return self.registration.showNotification(title, opts);
    })
  );
});

// Clicking a notification opens the window it is about: in a page that is
// already open if there is one, otherwise in a new one.
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const d = e.notification.data || {};
  e.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
      for (const client of list) {
        if (sameOrigin(client.url) && "focus" in client) {
          if (d.net && d.window) client.postMessage({ type: "kc-open", net: d.net, window: d.window });
          return client.focus();
        }
      }
      const q = d.net && d.window ? "/?open=" + encodeURIComponent(d.net + "\n" + d.window) : "/";
      if (clients.openWindow) return clients.openWindow(q);
    })
  );
});
