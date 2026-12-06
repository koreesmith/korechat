// IRC text formatting: turning *bold* style typing into control codes when a
// message is sent, and reading control codes back into styled segments.

export const CODES = { bold: "\x02", italic: "\x1D", underline: "\x1F", strike: "\x1E", mono: "\x11", reset: "\x0F", color: "\x03", reverse: "\x16" };

// The 16 classic mIRC colours, then the extended 16 to 98 mapped to greys.
const PALETTE = ["#ffffff", "#000000", "#00007f", "#009300", "#ff0000", "#7f0000", "#9c009c", "#fc7f00",
  "#ffff00", "#00fc00", "#009393", "#00ffff", "#0000fc", "#ff00ff", "#7f7f7f", "#d2d2d2"];
export const colorOf = n => (n >= 0 && n < 16 ? PALETTE[n] : n >= 16 && n < 99 ? `hsl(0 0% ${Math.round(((n - 16) / 82) * 100)}%)` : "");

// Markers a person types, and the code each becomes.
const MARKS = [["*", CODES.bold], ["_", CODES.italic], ["~", CODES.strike], ["`", CODES.mono]];

// A marker only counts when it hugs the text it styles and sits at a word
// edge, so 2*3*4, snake_case_name and "cd ~ and ~" are left alone.
export function toIrc(text) {
  let out = text;
  for (const [m, code] of MARKS) {
    const e = m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(^|[\\s(\\[])${e}(?=\\S)([^${e}\\n]*?\\S)${e}(?=$|[\\s.,!?;:)\\]])`, "g");
    out = out.replace(re, (_, pre, inner) => pre + code + inner + code);
  }
  return out;
}

// Wrap or unwrap the selection with a marker. Returns the new text and selection.
export function toggleMark(text, start, end, marker) {
  const sel = text.slice(start, end);
  const m = marker.length;
  if (text.slice(start - m, start) === marker && text.slice(end, end + m) === marker) {
    return { text: text.slice(0, start - m) + sel + text.slice(end + m), start: start - m, end: end - m };
  }
  return { text: text.slice(0, start) + marker + sel + marker + text.slice(end), start: start + m, end: end + m };
}

// Splits text into runs that share one style. Plain text is one run with an
// empty style. Colour numbers are kept as given.
export function parseFormat(text) {
  const out = [];
  let st = {}, buf = "";
  const flush = () => { if (buf) { out.push({ text: buf, style: { ...st } }); buf = ""; } };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === CODES.bold) { flush(); st = { ...st, bold: !st.bold }; }
    else if (c === CODES.italic) { flush(); st = { ...st, italic: !st.italic }; }
    else if (c === CODES.underline) { flush(); st = { ...st, underline: !st.underline }; }
    else if (c === CODES.strike) { flush(); st = { ...st, strike: !st.strike }; }
    else if (c === CODES.mono) { flush(); st = { ...st, mono: !st.mono }; }
    else if (c === CODES.reverse) { flush(); st = { ...st, reverse: !st.reverse }; }
    else if (c === CODES.reset) { flush(); st = {}; }
    else if (c === CODES.color) {
      flush();
      const m = /^(\d{1,2})(?:,(\d{1,2}))?/.exec(text.slice(i + 1));
      if (m) { st = { ...st, fg: Number(m[1]), ...(m[2] !== undefined ? { bg: Number(m[2]) } : {}) }; i += m[0].length; }
      else { const { fg, bg, ...rest } = st; st = rest; } // a bare colour code ends colour
    } else if (isStrayControl(c)) { /* shown as a box otherwise */ }
    else buf += c;
  }
  flush();
  return out;
}

// Control characters that mean nothing to us (everything below a space except
// tab and line breaks, and delete). Left in, a browser draws them as boxes.
const isStrayControl = c => { const n = c.charCodeAt(0); return (n < 32 && n !== 9 && n !== 10 && n !== 13) || n === 127; };

export const hasFormat = text => /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(text);

// CSS for a run's style.
export function cssFor(style) {
  const css = {};
  if (style.bold) css.fontWeight = 700;
  if (style.italic) css.fontStyle = "italic";
  const deco = [style.underline && "underline", style.strike && "line-through"].filter(Boolean);
  if (deco.length) css.textDecoration = deco.join(" ");
  if (style.mono) { css.fontFamily = "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace"; css.fontSize = "0.92em"; }
  let fg = style.fg !== undefined ? colorOf(style.fg) : "";
  let bg = style.bg !== undefined ? colorOf(style.bg) : "";
  if (style.reverse) [fg, bg] = [bg || "#000", fg || "#fff"];
  if (fg) css.color = fg;
  if (bg) { css.background = bg; css.borderRadius = 2; css.padding = "0 2px"; }
  return css;
}
