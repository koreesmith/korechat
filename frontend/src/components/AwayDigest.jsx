import { useTheme } from "../theme.jsx";
import { MONO } from "../helpers.jsx";
import { countLabel, digestHeadline, groupPlaces, placeLines } from "../digest.js";

// A summary of what was missed. On a computer it is a card at the top of the
// sidebar; on a phone it is a sheet over the bottom of the screen.
export function AwayDigest({ digest, away, isMobile, showingAll, onOpen, onMarkRead, onMarkAll, onShowAll, onDismiss }) {
  const T = useTheme();
  if (!digest || !digest.places?.length) return null;
  const groups = groupPlaces(digest.places);
  const more = digest.total - digest.places.length;
  const btn = { ...MONO, background: "none", border: `1px solid ${T.border}`, color: T.textDim, borderRadius: 14, padding: "3px 10px", fontSize: 12, cursor: "pointer" };

  const body = (
    <div data-testid="away-digest" role="region" aria-label="While you were away"
      style={{
        background: T.bgPanel, border: `1px solid ${T.border}`, color: T.text,
        ...(isMobile
          ? { position: "fixed", left: 0, right: 0, bottom: 0, zIndex: 230, maxHeight: "72vh", borderRadius: "14px 14px 0 0", boxShadow: "0 -8px 30px #0008", paddingBottom: "env(safe-area-inset-bottom)" }
          : { margin: "0 8px 8px", borderRadius: 8, maxHeight: "55vh" }),
        display: "flex", flexDirection: "column", overflow: "hidden",
      }}>
      <div style={{ padding: "12px 14px 8px", display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8, flexShrink: 0 }}>
        <div>
          <div style={{ ...MONO, fontSize: 14, fontWeight: 700, color: T.textBright }}>
            {away ? `Away for ${away}` : "While you were away"}
          </div>
          <div style={{ fontSize: 12, color: T.textFaint, marginTop: 2 }}>{digestHeadline(digest.places, digest.total)}</div>
        </div>
        <button onClick={onDismiss} aria-label="Dismiss" style={{ ...btn, border: "none", fontSize: 16, padding: "0 4px" }}>✕</button>
      </div>
      <div style={{ overflowY: "auto", padding: "0 6px", flex: 1 }}>
        {groups.map(g => (
          <div key={g.kind}>
            <div style={{ ...MONO, fontSize: 11, textTransform: "uppercase", letterSpacing: 0.5, color: T.textFaint, padding: "8px 8px 4px" }}>{g.title}</div>
            {g.places.map(p => (
              <div key={p.network_id + p.target} data-testid="digest-place"
                style={{ padding: "6px 8px", borderRadius: 6, borderTop: `1px solid ${T.borderFaint}` }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <button onClick={() => onOpen(p)} title="Open at the first unread message"
                    style={{ ...MONO, background: "none", border: "none", color: T.textBright, fontSize: 13, fontWeight: 700, cursor: "pointer", padding: isMobile ? "6px 0" : 0, textAlign: "left", flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {p.name}
                  </button>
                  <span style={{ ...MONO, fontSize: 11, color: p.kind === "channel" ? T.textFaint : T.accent, flexShrink: 0 }}>{countLabel(p)}</span>
                  <button onClick={() => onMarkRead(p)} aria-label={`Mark ${p.name} read`} title="Mark read" style={{ ...btn, padding: isMobile ? "6px 10px" : "1px 7px" }}>✓</button>
                </div>
                <div style={{ ...MONO, fontSize: 11, color: T.textFaint, marginTop: 1 }}>{p.network_name}</div>
                {placeLines(p).map((l, i) => (
                  <div key={i} style={{ fontSize: 12, color: T.textDim, marginTop: 3, lineHeight: 1.4, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    <span style={{ color: T.textFaint }}>{l.nick}: </span>{l.text}
                  </div>
                ))}
              </div>
            ))}
          </div>
        ))}
      </div>
      <div style={{ padding: "8px 12px 12px", display: "flex", gap: 8, flexWrap: "wrap", flexShrink: 0, borderTop: `1px solid ${T.borderFaint}` }}>
        {more > 0 && !showingAll && <button onClick={onShowAll} style={btn}>Show all {digest.total}</button>}
        <button onClick={onMarkAll} style={btn}>Mark all read</button>
        <button onClick={onDismiss} style={btn}>Dismiss</button>
      </div>
    </div>
  );
  return body;
}
