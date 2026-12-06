// Noticing that the server now serves a newer build than the page that is
// open. The built files have hashed names, so a new build means new names in
// the page the server hands out.

// The /assets/ files a page's html asks for, sorted.
export function assetsIn(html) {
  return Array.from(new Set(String(html || "").match(/\/assets\/[A-Za-z0-9._-]+\.(?:js|css)/g) || [])).sort();
}

// The /assets/ files the running page loaded.
export function runningAssets(doc) {
  const urls = [
    ...Array.from(doc.querySelectorAll("script[src]")).map(e => e.getAttribute("src")),
    ...Array.from(doc.querySelectorAll('link[rel="stylesheet"][href]')).map(e => e.getAttribute("href")),
  ];
  return assetsIn(urls.join(" "));
}

// True when the server serves a file the running page does not have. Nothing
// to compare (a dev server, an error page, an empty reply) is never "newer".
export function isStale(running, served) {
  if (!running.length || !served.length) return false;
  return served.some(f => !running.includes(f));
}

// Looks now, when the tab comes back, and every hour, never more often than
// every minute, and tells once. Returns a function that stops it.
export function watchForUpdate({ running, fetchPage, onStale, doc = document, setTimer = setInterval, clearTimer = clearInterval, now = Date.now, every = 60 * 60 * 1000, gap = 60 * 1000 }) {
  let last = -Infinity, told = false, stopped = false;
  const check = async (force) => {
    if (stopped || told) return;
    if (!force && now() - last < gap) return;
    last = now();
    let html = "";
    try { html = await fetchPage(); } catch { return; } // offline: try again later
    if (stopped || told) return;
    if (isStale(running, assetsIn(html))) { told = true; onStale(); }
  };
  const onVisible = () => { if (doc.visibilityState === "visible") check(false); };
  doc.addEventListener("visibilitychange", onVisible);
  const timer = setTimer(() => check(false), every);
  check(true);
  return () => { stopped = true; doc.removeEventListener("visibilitychange", onVisible); clearTimer(timer); };
}

export async function fetchServedPage() {
  const r = await fetch("/", { cache: "no-store", headers: { Accept: "text/html" } });
  if (!r.ok || !(r.headers.get("content-type") || "").includes("text/html")) return "";
  return r.text();
}
