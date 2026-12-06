// Server commands added by UnrealIRCd modules, and the replies they cause.

export const CLONES_USAGE = "Usage: /clones <min-sessions|nick> [server]   (needs the clones module on the server)";

// Why these arguments to /clones cannot be sent, or "" when they can. The
// server's own syntax is CLONES <min-num-of-sessions|nickname> [server], and
// CLONES alone makes the module show its own help, so no arguments is fine.
export function clonesProblem(args) {
  if (args.length === 0) return "";
  if (args.length > 2) return CLONES_USAGE;
  const [what, server] = args;
  if (/^\d+$/.test(what)) {
    const n = Number(what);
    if (n < 1 || n > 100000) return "The number of sessions must be between 1 and 100000.";
  } else if (!/^[^\s,:#&!*?\x00-\x1f\x7f]{1,64}$/.test(what)) {
    return "That is not a nick or a number of sessions. " + CLONES_USAGE;
  }
  if (server !== undefined && !/^[A-Za-z0-9._*-]{1,255}$/.test(server)) return "That is not a server name. " + CLONES_USAGE;
  return "";
}

// Replies like  :irc.example 379 me bob :is using modes +iwx  are about one
// person, but the line shown in the status window is only its last part, which
// leaves a list of several people unreadable. Put the person back in front.
// Only for replies that say "is ..." about a nick other than yourself.
// A 421 ("Unknown command") reply carries the command it is about in its
// second parameter, which is shown first so the answer is not anonymous.
export function numericText(params, me, command) {
  const text = params[params.length - 1] || "";
  if (command === "421" && params.length >= 3 && /^[A-Za-z0-9]{1,32}$/.test(params[1])) return `${params[1]}: ${text}`;
  if (params.length >= 3 && /^is /i.test(text)) {
    const who = params[1];
    if (who && who !== me && who !== "*" && !/\s/.test(who)) return `${who} ${text}`;
  }
  return text;
}

// What to do with a /command KoreChat has no meaning for. Servers add commands
// of their own (UnrealIRCd modules, services), so the line goes to the server
// as typed and its answer, including "Unknown command", is shown. Returns
//   { kind: "message" }          it is really text (a path such as /usr/bin/ls)
//   { kind: "send", line }       send this line to the server
//   { kind: "refuse", why }      do not send, and say why
// This is a guard against accidents, not a security boundary: /raw sends
// anything on purpose.
const MANAGED = new Set(["QUIT", "PASS", "USER", "CAP", "AUTHENTICATE", "PING", "PONG", "WEBIRC", "PROXY"]);
const DESTRUCTIVE = new Set(["DIE", "RESTART"]);

export function passThrough(cmd, rest) {
  const word = cmd.slice(1);
  const unknown = { kind: "refuse", why: `Unknown command: ${cmd}  (type /help)` };
  if (word.includes("/")) return { kind: "message" };
  if (!/^[A-Za-z][A-Za-z0-9]{0,30}$/.test(word)) return unknown;
  const name = word.toUpperCase();
  if (MANAGED.has(name)) return { kind: "refuse", why: `/${word} is handled by KoreChat and cannot be sent to the server this way. Use /raw if you really need it.` };
  if (DESTRUCTIVE.has(name)) return { kind: "refuse", why: `/${word} would stop the server. If you mean it, type /raw ${name}.` };
  if (/[\x00-\x1f\x7f]/.test(rest)) return { kind: "refuse", why: "That command has a line break or control character in it, so it was not sent." };
  const line = rest ? `${name} ${rest}` : name;
  if (line.length > 400) return { kind: "refuse", why: "That command is too long to send (400 characters at most)." };
  return { kind: "send", line };
}
