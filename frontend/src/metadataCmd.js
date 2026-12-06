// The /metadata command: IRCv3 user metadata (avatars and other keys).
//
// Servers answer in different ways (numerics 760 to 775, METADATA lines, FAIL
// METADATA), and the page also reads the "avatar" ones silently to show
// pictures. So replies are only shown when the person just asked for them,
// otherwise joining a channel would print a line for everyone's avatar.

export const METADATA_USAGE =
  "Usage: /metadata [target] list | get <key>... | set <key> [value] | clear | sub <key>... | unsub <key>... | subs | sync   " +
  "(target defaults to your own nick; * for sub, unsub and subs)";

const SUBS = new Set(["list", "get", "set", "clear", "sub", "unsub", "subs", "sync"]);
// These act on your own subscriptions, so the target is always *.
const STAR = new Set(["sub", "unsub", "subs"]);
const KEY = /^[A-Za-z0-9_.:/-]{1,200}$/;
const TARGET = /^(\*|[#&][^\s,\x00-\x1f\x7f]{1,200}|[^\s,:#&*?!@\x00-\x1f\x7f][^\s,!@\x00-\x1f\x7f]{0,63})$/;
const bad = /[\x00-\x1f\x7f]/;

// Which metadata capability the network agreed: "draft/metadata-2",
// "draft/metadata" (the older one some servers still have), or "".
export function metadataCap(acked) {
  const a = acked || [];
  if (a.includes("draft/metadata-2")) return "draft/metadata-2";
  if (a.includes("draft/metadata")) return "draft/metadata";
  return "";
}

// Turn what was typed into { line } to send, { info } to show only, or
// { error }. args is the words after /metadata, rest the text after it, and
// acked the capabilities the network agreed.
export function buildMetadata(args, rest, me, acked) {
  const cap = metadataCap(acked);
  if (!cap) return { error: "This network did not agree to IRCv3 metadata, so /metadata cannot be used here. (/caps lists what it did agree to.)" };
  if (args.length === 0) {
    return { info: `Metadata is on for this network (${cap}). ${METADATA_USAGE}` };
  }
  let i = 0, target = null;
  if (!SUBS.has(args[0].toLowerCase())) { target = args[0]; i = 1; }
  const sub = (args[i] || "").toLowerCase();
  if (!SUBS.has(sub)) return { error: args[i] ? `Unknown metadata command "${args[i]}". ${METADATA_USAGE}` : METADATA_USAGE };
  if (target === null) target = STAR.has(sub) ? "*" : me;
  if (!target) return { error: "Your nick is not known yet. Give a target: /metadata <nick> " + sub };
  if (STAR.has(sub) && target !== "*") return { error: `/metadata ${sub} always applies to you, so the target must be * (or left out).` };
  if (!TARGET.test(target)) return { error: `"${target}" is not a nick or channel.` };
  const words = args.slice(i + 1);
  if (bad.test(rest)) return { error: "That command has a line break or control character in it, so it was not sent." };

  switch (sub) {
    case "list": case "clear": case "subs": case "sync":
      if (words.length) return { error: `/metadata ${sub} takes no keys. ${METADATA_USAGE}` };
      return { line: `METADATA ${target} ${sub.toUpperCase()}` };
    case "get": case "sub": case "unsub": {
      if (!words.length) return { error: `/metadata ${sub} needs at least one key. ${METADATA_USAGE}` };
      const badKey = words.find(w => !KEY.test(w));
      if (badKey) return { error: `"${badKey}" is not a valid key (letters, digits and _ . : / - only).` };
      return { line: `METADATA ${target} ${sub.toUpperCase()} ${words.join(" ")}` };
    }
    case "set": {
      if (!words.length) return { error: `/metadata set needs a key. ${METADATA_USAGE}` };
      if (!KEY.test(words[0])) return { error: `"${words[0]}" is not a valid key (letters, digits and _ . : / - only).` };
      // The value is everything after the key, spaces included. None removes the key.
      const m = rest.match(/\bset\s+\S+\s*([\s\S]*)$/i);
      const value = (m ? m[1] : words.slice(1).join(" ")).trim();
      const line = value ? `METADATA ${target} SET ${words[0]} :${value}` : `METADATA ${target} SET ${words[0]}`;
      if (line.length > 400) return { error: "That value is too long to send (400 characters at most)." };
      return { line };
    }
  }
  return { error: METADATA_USAGE };
}

// ---- Showing the server's answers ------------------------------------------

const WINDOW_MS = 12000;
const asked = new Map(); // network id -> { chan, until }

// Note that the person just asked, so answers in the next few seconds are shown
// in the window they typed in.
export function expectMetadata(netId, chan, now = Date.now()) {
  asked.set(netId, { chan, until: now + WINDOW_MS });
}

export function metadataWindow(netId, now = Date.now()) {
  const a = asked.get(netId);
  if (!a) return null;
  if (now > a.until) { asked.delete(netId); return null; }
  return a.chan;
}

export function metadataDone(netId) { asked.delete(netId); }

// Wording for each numeric. The first words of params[0] are our nick.
const TEXT = {
  "762": "End of metadata.",
  "764": "The server's limit on metadata keys is reached.",
  "765": "That target is not valid for metadata.",
  "766": "Not set.",
  "767": "That key name is not valid.",
  "768": "That key is not set.",
  "769": "You may not change that key.",
  "770": "Subscribed.",
  "771": "Unsubscribed.",
  "772": "Your subscriptions.",
  "773": "Try the sync again later.",
  "774": "Try the sync again later.",
  "775": "Too many subscriptions.",
};

export const isMetadataNumeric = c => /^7(6\d|7[0-5])$/.test(c);

// One line for a reply, or null when it is not a metadata reply.
// Key values:  761  me target key visibility :value   and   METADATA target key visibility :value
export function formatMetadataReply(command, params) {
  const p = params || [];
  if (command === "METADATA" || command === "760" || command === "761") {
    const f = command === "METADATA" ? p : p.slice(1);
    if (f.length < 2) return null;
    const [target, key, vis, value] = f.length >= 4 ? f : [f[0], f[1], "", f[2]];
    const shown = value === undefined || value === "" ? "(no value)" : value;
    return `${target} ${key}${vis && vis !== "*" ? ` [${vis}]` : ""} = ${shown}`;
  }
  if (command === "FAIL") {
    // FAIL METADATA <code> [context...] :description
    return `Refused: ${p.slice(1, -1).join(" ")}${p.length > 2 ? ": " : ""}${p[p.length - 1] || ""}`.replace(/\s+$/, "");
  }
  if (isMetadataNumeric(command)) {
    const base = TEXT[command] || (p[p.length - 1] || "Metadata reply.");
    // 766 and the key errors name the target and key in the middle.
    const named = p.slice(1, -1).filter(Boolean);
    const detail = named.length ? ` (${named.join(" ")})` : "";
    const server = p[p.length - 1];
    if (command === "762") return server && server !== p[0] ? server.charAt(0).toUpperCase() + server.slice(1) : base;
    return `${base.replace(/\.$/, "")}${detail}${server && server !== p[0] && !/^End of/i.test(server) && command !== "772" ? `: ${server}` : ""}`;
  }
  return null;
}
