// Installing KoreChat as an app. Browsers that can offer an install button
// send an event once the page qualifies; keep it so Settings can use it later.

let deferred = null;
const listeners = new Set();
const tell = () => listeners.forEach(f => f());

export function watchInstall() {
  if (typeof window === "undefined") return;
  window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); deferred = e; tell(); });
  window.addEventListener("appinstalled", () => { deferred = null; tell(); });
}

export function onInstallChange(f) { listeners.add(f); return () => listeners.delete(f); }

export function canPrompt() { return !!deferred; }

// Shows the browser's install dialog. Resolves "accepted", "dismissed" or "unavailable".
export async function promptInstall() {
  if (!deferred) return "unavailable";
  const e = deferred;
  deferred = null;
  tell();
  await e.prompt();
  const r = await e.userChoice.catch(() => ({ outcome: "dismissed" }));
  return r.outcome === "accepted" ? "accepted" : "dismissed";
}

// What to tell the person. env: { standalone, ios, canPrompt }.
export function installAdvice(env) {
  if (env.standalone) return { kind: "installed", text: "KoreChat is installed on this device." };
  if (env.canPrompt) return { kind: "prompt", text: "Install KoreChat to open it from your home screen or app list, in its own window." };
  if (env.ios) return { kind: "ios", text: "On iPhone and iPad: tap the Share button in Safari, then Add to Home Screen." };
  return { kind: "none", text: "Your browser's menu may offer Install app or Add to Home Screen. Browsers only offer it when KoreChat is opened over https." };
}

export function currentEnv() {
  const nav = typeof navigator !== "undefined" ? navigator : {};
  return {
    standalone: typeof window !== "undefined" && (window.matchMedia?.("(display-mode: standalone)").matches || nav.standalone === true),
    ios: /iPhone|iPad|iPod/.test(nav.userAgent || ""),
    canPrompt: canPrompt(),
  };
}
