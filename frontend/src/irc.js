// ─── IRCv3 Parser ─────────────────────────────────────────────────────────────
export function parseIRC(raw) {
  let pos = 0;
  const msg = { tags: {}, prefix: "", command: "", params: [] };
  if (raw[pos] === "@") {
    pos++;
    const end = raw.indexOf(" ", pos);
    if (end === -1) return msg;
    raw.slice(pos, end).split(";").forEach(t => {
      const eq = t.indexOf("=");
      const k = eq === -1 ? t : t.slice(0, eq);
      const v = eq === -1 ? "" : t.slice(eq + 1)
        .replace(/\\:/g,";").replace(/\\s/g," ")
        .replace(/\\r/g,"\r").replace(/\\n/g,"\n").replace(/\\\\/g,"\\");
      if (k) msg.tags[k] = v;
    });
    pos = end + 1;
  }
  if (raw[pos] === ":") {
    pos++;
    const end = raw.indexOf(" ", pos);
    if (end === -1) { msg.prefix = raw.slice(pos); return msg; }
    msg.prefix = raw.slice(pos, end);
    pos = end + 1;
  }
  const ce = raw.indexOf(" ", pos);
  if (ce === -1) { msg.command = raw.slice(pos).toUpperCase(); return msg; }
  msg.command = raw.slice(pos, ce).toUpperCase();
  pos = ce + 1;
  while (pos < raw.length) {
    if (raw[pos] === ":") { msg.params.push(raw.slice(pos + 1)); break; }
    const end = raw.indexOf(" ", pos);
    if (end === -1) { msg.params.push(raw.slice(pos)); break; }
    msg.params.push(raw.slice(pos, end));
    pos = end + 1;
  }
  return msg;
}

export function nickOf(prefix) {
  if (!prefix) return "";
  const i = prefix.indexOf("!");
  return i === -1 ? prefix : prefix.slice(0, i);
}
