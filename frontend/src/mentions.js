// True when `text` addresses `nick` as a whole word. Nick characters beyond
// letters and digits ([ ] \ ` ^ { | } - _) count as part of the word, so
// "bob" does not match "bobby" or "bob_away".
export function mentionsNick(text, nick) { return containsWord(text, nick); }

// The same rule for any word: a keyword is matched like a nick, ignoring case.
export function containsWord(text, nick) {
  nick = (nick || "").trim();
  if (!text || !nick) return false;
  const esc = nick.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const word = "A-Za-z0-9_\\[\\]\\\\`^{|}\\-";
  return new RegExp(`(?<![${word}])${esc}(?![${word}])`, "i").test(text);
}
