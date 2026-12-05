import { API_BASE } from "./config.js";

const ROOT = API_BASE.replace("/networks", "");
const KEY = "kc_link_previews";

// Previews are on unless switched off. The server fetches the page, so the
// site never sees the reader's address.
export function previewsEnabled() {
  try { return localStorage.getItem(KEY) !== "0"; } catch { return true; }
}
export function setPreviewsEnabled(on) {
  try { localStorage.setItem(KEY, on ? "1" : "0"); } catch { /* storage unavailable */ }
}

const IMAGE_RE = /\.(jpe?g|png|gif|webp)(\?[^\s]*)?$/i;
const SNIPPET_RE = /\/snippets\/[a-zA-Z0-9_-]+/;

// Trailing punctuation is not part of a link, and a closing bracket only is
// when something inside the link opened it (wiki/Foo_(bar)).
export function trimLink(raw) {
  let u = raw;
  for (;;) {
    const last = u[u.length - 1];
    const open = { ")": "(", "]": "[", "}": "{" }[last];
    if (/[.,;:!?'"]/.test(last)) u = u.slice(0, -1);
    else if (open && u.split(last).length > u.split(open).length) u = u.slice(0, -1);
    else return u;
  }
}

// The link a preview should be shown for: the first web link that is not a
// picture or a snippet of ours. Trailing punctuation is not part of the link.
export function previewUrl(text, ownOrigin = "") {
  for (const m of (text || "").matchAll(/https?:\/\/[^\s<>"]+/g)) {
    const url = trimLink(m[0]);
    if (IMAGE_RE.test(url) || SNIPPET_RE.test(url)) continue;
    if (ownOrigin && url.startsWith(ownOrigin)) continue;
    return url;
  }
  return null;
}

// A picture from another site, loaded through the server so the site only
// sees the server. Our own pictures are used as they are.
export function proxiedImage(url, ownOrigin = "") {
  if (!url || url.startsWith("/") || url.startsWith("data:") || url.startsWith("blob:")) return url;
  if (ownOrigin && url.startsWith(ownOrigin)) return url;
  if (!previewsEnabled()) return url;
  return `${ROOT}/preview/image?url=${encodeURIComponent(url)}`;
}

const cache = new Map(); // url -> Promise<preview | null>
export function loadPreview(url) {
  if (!cache.has(url)) {
    const p = fetch(`${ROOT}/preview?url=${encodeURIComponent(url)}`, { credentials: "include" })
      .then(r => (r.ok ? r.json() : null))
      .catch(() => null);
    cache.set(url, p);
    if (cache.size > 300) cache.delete(cache.keys().next().value);
  }
  return cache.get(url);
}
