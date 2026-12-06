import { useEffect } from "react";
import { appHeight, swipeAction, swipeIgnored } from "./touch.js";

// Keeps the app as tall as what is visible, so the message box stays above an
// on-screen keyboard. Sets --kc-vh on the page, which the page's css uses.
export function useAppHeight() {
  useEffect(() => {
    const root = document.documentElement;
    const vv = window.visualViewport;
    const apply = () => {
      root.style.setProperty("--kc-vh", appHeight(window.innerHeight, vv) + "px");
      if (vv && vv.offsetTop > 0) window.scrollTo(0, 0); // iPhones scroll the page up when the keyboard opens
    };
    apply();
    window.addEventListener("resize", apply);
    vv?.addEventListener("resize", apply);
    vv?.addEventListener("scroll", apply);
    return () => {
      window.removeEventListener("resize", apply);
      vv?.removeEventListener("resize", apply);
      vv?.removeEventListener("scroll", apply);
      root.style.removeProperty("--kc-vh");
    };
  }, []);
}

// A swipe in from the left edge opens the menu; a swipe left closes it.
export function useMenuSwipe(enabled, menuOpen, setMenuOpen) {
  useEffect(() => {
    if (!enabled) return;
    let start = null;
    const down = e => {
      const t = e.touches[0];
      start = e.touches.length === 1 && !swipeIgnored(e.target) ? { x: t.clientX, y: t.clientY, t: Date.now() } : null;
    };
    const up = e => {
      const t = e.changedTouches[0];
      const act = start && t ? swipeAction(start, { x: t.clientX, y: t.clientY, t: Date.now() }, menuOpen) : null;
      start = null;
      if (act === "open") setMenuOpen(true);
      if (act === "close") setMenuOpen(false);
    };
    const cancel = () => { start = null; };
    document.addEventListener("touchstart", down, { passive: true });
    document.addEventListener("touchend", up, { passive: true });
    document.addEventListener("touchcancel", cancel, { passive: true });
    return () => {
      document.removeEventListener("touchstart", down);
      document.removeEventListener("touchend", up);
      document.removeEventListener("touchcancel", cancel);
    };
  }, [enabled, menuOpen, setMenuOpen]);
}
