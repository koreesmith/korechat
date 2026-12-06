// KoreChat Service Worker - PWA support
// Network-first for all app files — never serve stale JS
const CACHE = "korechat-v2";

self.addEventListener("install", e => {
  e.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  // Pictures and files hosted elsewhere go straight to the browser.
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  if (url.pathname.startsWith("/ws")) return;

  // Network-first: always try network, fall back to cache only for icons/manifest
  e.respondWith(
    fetch(e.request)
      .then(res => {
        // Only cache icons and manifest, not app code
        if (res.ok && (url.pathname.startsWith("/icons/") ||
            url.pathname === "/manifest.json")) {
          caches.open(CACHE).then(c => c.put(e.request, res.clone()));
        }
        return res;
      })
      .catch(() => caches.match(e.request))
  );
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
