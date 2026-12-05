// Replies and threads: finding a message's parent among the loaded messages,
// counting replies, and shortening a message for quoting.

// Lookup tables over one window's messages.
export function indexReplies(msgs) {
  const byMsgid = new Map();
  const replies = new Map();
  for (const m of msgs || []) {
    if (m.type !== "message") continue;
    if (m.msgid) byMsgid.set(m.msgid, m);
    if (m.replyTo) replies.set(m.replyTo, (replies.get(m.replyTo) || 0) + 1);
  }
  return { byMsgid, replies };
}

// A message as a one-line quote: no formatting codes, actions spelt out,
// cut at max characters.
export function quoteText(text, max = 140) {
  let t = (text || "")
    .replace(/\x03(\d{1,2}(,\d{1,2})?)?/g, "")
    .replace(/[\x02\x1D\x1E\x1F\x16\x11\x0F]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const action = /^\x01ACTION (.*?)\x01?$/.exec(t);
  if (action) t = action[1];
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
}

export const repliesLabel = n => (n === 1 ? "1 reply" : `${n} replies`);
