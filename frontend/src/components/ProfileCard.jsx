import { useEffect } from "react";
import { useTheme } from "../theme.jsx";
import { MONO } from "../helpers.jsx";
import { Avatar } from "./Avatar.jsx";
import { idleText, useProfile } from "../profiles.js";

const ROLE = { "~": "Owner", "&": "Admin", "@": "Operator", "%": "Half-operator", "+": "Voiced" };
const roleOf = prefix => ROLE[(prefix || "")[0]] || "";

// A person's card: who they are, whether they are around, and what to do next.
// The details come from WHOIS, so what shows depends on what the network says.
export function ProfileCard({ netId, nick, role, online, isSelf, networkName, onClose, onMessage, onOpenChannel, onRawWhois }) {
  const T = useTheme();
  const { status, info } = useProfile(netId, nick);

  useEffect(() => {
    const k = e => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);

  const away = !!info?.away;
  const dot = status === "none" || online === false ? T.textGhost : away ? T.amber : T.green;
  const state = status === "none" ? "Not on this network right now" : status === "loading" ? "Looking up…" : away ? "Away" : "Online";
  const idle = info && info.idle != null ? idleText(info.idle) : "";

  const Row = ({ label, children }) => (
    <div style={{ display: "flex", gap: 12, padding: "6px 0", fontSize: 14, lineHeight: 1.45 }}>
      <div style={{ width: 92, flexShrink: 0, color: T.textFaint, fontSize: 13 }}>{label}</div>
      <div style={{ flex: 1, minWidth: 0, color: T.text, overflowWrap: "anywhere" }}>{children}</div>
    </div>
  );
  const btn = (primary) => ({ ...MONO, cursor: "pointer", fontSize: 13, fontWeight: 700, borderRadius: 6, padding: "7px 14px",
    border: primary ? "none" : `1px solid ${T.border}`, background: primary ? T.accent : "transparent", color: primary ? "#0a1628" : T.textDim });

  return (
    <div style={{ position: "fixed", inset: 0, background: "#00000088", zIndex: 310, display: "flex", alignItems: "center", justifyContent: "center", padding: 12 }}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-label={`Profile of ${nick}`}
        style={{ background: T.bgPanel, border: `1px solid ${T.border}`, borderRadius: 12, width: "min(400px,96vw)", maxHeight: "90vh", overflowY: "auto", boxShadow: "0 20px 60px rgba(0,0,0,0.5)" }}>
        <div style={{ padding: "22px 22px 14px", display: "flex", gap: 16, alignItems: "center", borderBottom: `1px solid ${T.borderFaint}` }}>
          <Avatar nick={nick} size={64} netId={netId} />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 20, fontWeight: 700, color: T.textBright, overflowWrap: "anywhere" }}>{nick}</div>
            {info?.realname && info.realname.toLowerCase() !== nick.toLowerCase() && <div style={{ fontSize: 14, color: T.textDim, overflowWrap: "anywhere" }}>{info.realname}</div>}
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 4, fontSize: 13, color: T.textDim }}>
              <span style={{ width: 8, height: 8, borderRadius: "50%", background: dot, display: "inline-block" }} />
              {state}{status === "ok" && idle && !away ? ` · ${idle}` : ""}
            </div>
          </div>
          <button onClick={onClose} aria-label="Close" style={{ alignSelf: "flex-start", background: "transparent", border: "none", color: T.textFaint, fontSize: 22, cursor: "pointer", lineHeight: 1 }}>×</button>
        </div>

        <div style={{ padding: "10px 22px" }}>
          {away && <Row label="Away">{info.away}</Row>}
          {roleOf(role) && <Row label="Role here">{roleOf(role)}</Row>}
          {info?.oper && <Row label="Network">IRC operator</Row>}
          {info?.account && <Row label="Account">{info.account}</Row>}
          {info && <Row label="Connects from"><span style={MONO}>{info.user}@{info.host}</span></Row>}
          {info?.server && <Row label="Server">{info.server}{info.serverInfo ? ` (${info.serverInfo})` : ""}</Row>}
          {info?.secure && <Row label="Connection">Encrypted</Row>}
          {info && info.signon && <Row label="Signed on">{new Date(info.signon * 1000).toLocaleString()}</Row>}
          {networkName && <Row label="Network">{networkName}</Row>}
          {info?.channels?.length > 0 && (
            <Row label="Channels">
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {info.channels.map(c => (
                  <button key={c.name} onClick={() => onOpenChannel(c.name)} title={roleOf(c.prefix) ? `${roleOf(c.prefix)} in ${c.name}` : c.name}
                    style={{ ...MONO, cursor: "pointer", fontSize: 12, color: T.accent, background: T.accentBg, border: "none", borderRadius: 10, padding: "2px 9px" }}>
                    {c.prefix ? c.prefix[0] : ""}{c.name}
                  </button>
                ))}
              </div>
            </Row>
          )}
          {status === "none" && <div style={{ fontSize: 14, color: T.textFaint, padding: "6px 0" }}>There is no one called {nick} on this network at the moment. You can still open the conversation to read past messages.</div>}
        </div>

        <div style={{ padding: "12px 22px 18px", display: "flex", gap: 8, flexWrap: "wrap", borderTop: `1px solid ${T.borderFaint}` }}>
          {!isSelf && <button style={btn(true)} onClick={onMessage}>Message</button>}
          <button style={btn(false)} onClick={onRawWhois}>Show full WHOIS</button>
        </div>
      </div>
    </div>
  );
}
