export const PICKER_H = 360;

// Where the emoji panel goes: under the button when it fits, otherwise above
// it, and always inside the window. The panel is drawn on the page itself so
// the message list cannot clip it.
export function pickerPlace(anchor, vw, vh) {
  const w = Math.min(380, vw - 16);
  let top = anchor.bottom + 4;
  if (top + PICKER_H > vh - 8) top = Math.max(8, anchor.top - PICKER_H - 4);
  const left = Math.min(Math.max(8, anchor.right - w), vw - w - 8);
  return { top, left, width: w };
}
