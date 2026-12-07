// Phone behaviour that does not need a browser to test: where the screen is
// when the keyboard is up, and what a swipe means.

// How much of the bottom of the screen an on-screen keyboard covers. The page
// is pinned to the whole screen (position: fixed), and only this much is taken
// off its bottom edge. It is worked out from how far the visible area falls
// short of the window, so it never depends on what the window height is
// reported to be, which is not reliable in an installed iPhone app. Small
// differences (a collapsing browser bar) are not a keyboard and are ignored.
export const KEYBOARD_MIN = 100;
export function keyboardInset(innerHeight, vv) {
  if (!vv || !(vv.height > 0)) return 0;
  const covered = Math.round(innerHeight - vv.height - (vv.offsetTop || 0));
  return covered >= KEYBOARD_MIN ? covered : 0;
}

// In an installed iPhone app the window can be reported shorter than the screen
// by exactly the height of the status bar, leaving that much empty space (plus
// the home bar) under the message box. When, and only when, the shortfall is
// that size, the app is stretched down to the real bottom of the screen. Any
// other difference is left alone, so a window that really is shorter (a
// browser bar, a split screen, landscape) is never stretched.
export function standaloneGap({ standalone, innerWidth, innerHeight, screenHeight, insetTop }) {
  if (!standalone || !(innerHeight > innerWidth)) return 0;
  const gap = Math.round(screenHeight - innerHeight);
  return gap > 0 && gap <= Math.round(insetTop) + 2 ? gap : 0;
}

// A swipe that opens the menu starts in the left strip of the screen. The very
// edge is left alone on purpose: phones use it for their own "go back" swipe.
export const EDGE = 110;
export const MIN_SWIPE = 60; // and moves at least this far
export const MAX_MS = 800;

// "open" the menu, "close" it, or null when it was not a swipe for us.
// start and end are { x, y, t } from the first and last touch point.
export function swipeAction(start, end, menuOpen) {
  if (!start || !end) return null;
  const dx = end.x - start.x, dy = end.y - start.y, ms = end.t - start.t;
  if (ms > MAX_MS || Math.abs(dx) < MIN_SWIPE) return null;
  if (Math.abs(dy) > Math.abs(dx) * 0.6) return null; // mostly sideways only
  if (!menuOpen && dx > 0 && start.x <= EDGE) return "open";
  if (menuOpen && dx < 0) return "close";
  return null;
}

// Should a touch that started on this element be ignored for swiping? Text
// boxes, scrolling code and the like use sideways movement themselves.
export function swipeIgnored(el) {
  for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
    const tag = n.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || n.isContentEditable) return true;
    if (n.dataset && n.dataset.noSwipe !== undefined) return true;
  }
  return false;
}

// On a touch screen a tap on a message shows its actions. Not when the tap was
// really on a link, picture, button or box inside it, or ended a text selection.
export function wantsActionTap(el, selection = "") {
  if (selection && selection.trim()) return false;
  for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
    if (n.dataset && n.dataset.mid !== undefined) return true; // reached the message row
    const tag = n.tagName;
    if (tag === "A" || tag === "BUTTON" || tag === "IMG" || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "VIDEO" || tag === "AUDIO") return false;
    if (n.getAttribute && (n.getAttribute("role") === "button" || n.getAttribute("role") === "menuitem")) return false;
  }
  return true;
}
