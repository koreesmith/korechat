// What /caps says, and when a reaction is known not to have been sent.
// Pure functions so they can be tested without a browser.

const bare = c => c.split("=")[0];

// Lines for /caps. offered and acked are lists of capability names; offered
// entries may carry a value ("sasl=PLAIN").
export function describeCaps(offered = [], acked = []) {
  const on = new Set(acked.map(bare));
  const lines = [];
  if (!offered.length && !acked.length) {
    return ["No capability list yet for this network. It arrives while connecting; try /reconnect, then /caps again."];
  }
  const names = offered.map(bare);
  lines.push(`The server offered ${names.length} capabilit${names.length === 1 ? "y" : "ies"}; ${on.size} enabled for this connection.`);
  lines.push(`Enabled: ${[...on].sort().join(", ") || "none"}`);
  const notAsked = offered.filter(c => !on.has(bare(c))).sort();
  if (notAsked.length) lines.push(`Offered but not used by KoreChat: ${notAsked.join(", ")}`);
  const wanted = ["message-tags", "echo-message", "draft/message-redaction", "draft/chathistory"].filter(c => !on.has(c));
  if (wanted.length) lines.push(`Not enabled here: ${wanted.join(", ")}${offered.length && wanted.some(c => !names.includes(c)) ? " (not offered by the server)" : ""}`);
  if (on.has("message-tags")) {
    lines.push("message-tags is enabled, so reactions, typing indicators and replies are sent. If other people still do not see your reactions, the server is probably not passing the +draft/react tag on to them (UnrealIRCd needs a module or setting for that); this page cannot see past the server.");
  } else {
    lines.push("message-tags is NOT enabled, so reactions, typing indicators and replies are not sent to this server. Reactions are kept only for you.");
  }
  return lines;
}

// The warning to show when someone reacts, or "" when there is nothing to
// say. Silent while the capability list has not arrived yet.
export function reactionNotice(acked = []) {
  if (!acked.length || acked.map(bare).includes("message-tags")) return "";
  return "This server did not enable message-tags, so your reaction was not sent to anyone. It is kept here only. Type /caps to see what the server agreed to.";
}
