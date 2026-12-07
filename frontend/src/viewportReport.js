// What the screen looks like to the page, for /viewport: the numbers that decide
// where the message box sits. Used to find out why a phone shows empty space
// that a desktop browser does not.

export function describeViewport(m) {
  const n = v => (v === undefined || v === null || Number.isNaN(v) ? "n/a" : String(Math.round(v * 10) / 10));
  const rect = r => (r ? `top ${n(r.top)}, bottom ${n(r.bottom)}, height ${n(r.height)}` : "n/a");
  return [
    `window: ${n(m.innerWidth)} x ${n(m.innerHeight)}, screen: ${n(m.screenWidth)} x ${n(m.screenHeight)}, pixel ratio ${n(m.dpr)}`,
    `visible area: height ${n(m.vvHeight)}, offset ${n(m.vvOffsetTop)}, covered by a keyboard: ${n(m.kb)}`,
    `safe areas: top ${n(m.insetTop)}, bottom ${n(m.insetBottom)}, left ${n(m.insetLeft)}, right ${n(m.insetRight)}`,
    `app: ${rect(m.root)}`,
    `message box: ${rect(m.inputbar)}`,
    `installed app: ${m.standalone ? "yes" : "no"}, stretched to the screen by ${n(m.gap || 0)}`,
  ];
}

// The safe-area insets (notch, home bar) in pixels.
export function safeInsets(win = window) {
  const doc = win.document;
  const probe = doc.createElement("div");
  probe.style.cssText = "position:fixed;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)";
  doc.body.appendChild(probe);
  const cs = win.getComputedStyle(probe);
  const px = v => parseFloat(v) || 0;
  const insets = { insetTop: px(cs.paddingTop), insetRight: px(cs.paddingRight), insetBottom: px(cs.paddingBottom), insetLeft: px(cs.paddingLeft) };
  probe.remove();
  return insets;
}

export function isStandalone(win = window) {
  return !!(win.matchMedia && win.matchMedia("(display-mode: standalone)").matches) || win.navigator.standalone === true;
}

export function measureViewport(win = window) {
  const doc = win.document;
  const vv = win.visualViewport;
  const insets = safeInsets(win);
  const r = sel => { const e = doc.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, height: b.height }; };
  return {
    innerWidth: win.innerWidth, innerHeight: win.innerHeight, screenWidth: win.screen && win.screen.width, screenHeight: win.screen && win.screen.height,
    dpr: win.devicePixelRatio, vvHeight: vv && vv.height, vvOffsetTop: vv && vv.offsetTop,
    kb: parseFloat(doc.documentElement.style.getPropertyValue("--kc-kb")) || 0,
    ...insets, root: r("#root"), inputbar: r(".kc-inputbar"),
    standalone: isStandalone(win),
    gap: parseFloat(doc.documentElement.style.getPropertyValue("--kc-gap")) || 0,
  };
}
