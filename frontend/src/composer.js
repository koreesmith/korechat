// Helpers for the multi-line input box.

// IRC has no multi-line message, so a longer paste is sent as separate lines.
// Past this many lines the box offers a code block instead of flooding.
export const MAX_DIRECT_LINES = 20;

// The lines to send for the text in the box: trailing whitespace is dropped
// and blank lines are skipped.
export function splitLines(text) {
  return (text || "").replace(/\r\n?/g, "\n").split("\n").map(l => l.replace(/\s+$/, "")).filter(l => l.trim() !== "");
}

// Lines that would run as commands if sent (a pasted "/quit", for example).
export function commandLines(lines) {
  return lines.filter(l => l.startsWith("/"));
}

// Whether an arrow key should move through history rather than move the caret
// inside the text. Up only recalls from the first line, down from the last.
export function caretOnFirstLine(value, pos) { return !value.slice(0, pos).includes("\n"); }
export function caretOnLastLine(value, pos)  { return !value.slice(pos).includes("\n"); }
