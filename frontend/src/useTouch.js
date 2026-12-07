import { useEffect } from "react";
import { isStandalone, safeInsets } from "./viewportReport.js";
import { keyboardInset, standaloneGap, swipeAction, swipeIgnored } from "./touch.js";

// Keeps the message box above an on-screen keyboard: sets --kc-kb to how much of
// the bottom of the screen the keyboard covers (0 when there is none), which the
// page's css takes off the bottom of the app. --kc-gap is how far an installed
// iPhone app's window falls short of the screen, which the css adds back.
export function useAppHeight() {
  useEffect(() => {
    const root = document.documentElement;
    const vv = window.visualViewport;
    const apply = () => {
      root.style.setProperty("--kc-kb", keyboardInset(window.innerHeight, vv) + "px");
      const gap = standaloneGap({ standalone: isStandalone(), innerWidth: window.innerWidth, innerHeight: window.innerHeight,
        screenHeight: window.screen && window.screen.height, insetTop: safeInsets().insetTop });
      root.style.setProperty("--kc-gap", gap + "px");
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
      root.style.removeProperty("--kc-kb");
      root.style.removeProperty("--kc-gap");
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
