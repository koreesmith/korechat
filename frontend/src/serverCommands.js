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
export function numericText(params, me) {
  const text = params[params.length - 1] || "";
  if (params.length >= 3 && /^is /i.test(text)) {
    const who = params[1];
    if (who && who !== me && who !== "*" && !/\s/.test(who)) return `${who} ${text}`;
  }
  return text;
}
