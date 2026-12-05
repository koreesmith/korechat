import { useEffect, useMemo, useRef, useState } from "react";
import { useTheme } from "../theme.jsx";
import { MONO } from "../helpers.jsx";
import { GROUPS, recentEmoji, searchEmoji } from "../emoji.js";

// A panel of emoji with search, categories and the ones used most recently.
export function EmojiPicker({ index, onPick, onClose }) {
  const T = useTheme();
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState(0);
  const [hover, setHover] = useState(null);
  const ref = useRef(null);
  const recents = useMemo(recentEmoji, []);

  useEffect(() => {
    const away = e => { if (ref.current && !ref.current.contains(e.target) && !e.target.closest?.("[data-emoji-toggle]")) onClose(); };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [onClose]);

  const shown = useMemo(() => {
    if (!index) return [];
    if (query.trim()) return searchEmoji(index, query, 96);
    return index.filter(e => e.group === group);
  }, [index, query, group]);
  const recentItems = useMemo(() => (index && !query.trim() ? recents.map(c => index.find(e => e.char === c)).filter(Boolean) : []), [index, recents, query]);

  const cell = e => (
    <button key={e.char} onClick={() => onPick(e.char)} onMouseEnter={() => setHover(e)} title={`:${e.codes[0] || e.name}:`}
      style={{ background: "transparent", border: "none", cursor: "pointer", fontSize: 22, lineHeight: 1, padding: 4, borderRadius: 5, width: 34, height: 34 }}>
      {e.char}
    </button>
  );

  return (
    <div ref={ref} role="dialog" aria-label="Emoji"
      style={{ background: T.bgPanel, border: `1px solid ${T.border}`, borderRadius: 10, marginBottom: 8, boxShadow: "0 8px 32px #0006", width: "min(380px,100%)", display: "flex", flexDirection: "column", maxHeight: 360 }}>
      <div style={{ padding: "8px 10px 4px" }}>
        <input autoFocus value={query} onChange={e => setQuery(e.target.value)} placeholder="Search emoji"
          onKeyDown={e => { if (e.key === "Escape") onClose(); }}
          style={{ width: "100%", boxSizing: "border-box", background: T.bgInput, border: `1px solid ${T.border}`, color: T.text, borderRadius: 6, padding: "6px 10px", fontSize: 14, outline: "none" }} />
      </div>
      {!query.trim() && (
        <div style={{ display: "flex", gap: 2, padding: "2px 8px", borderBottom: `1px solid ${T.borderFaint}` }}>
          {GROUPS.map(g => (
            <button key={g.id} title={g.label} onClick={() => setGroup(g.id)}
              style={{ background: group === g.id ? T.accentBg : "transparent", border: "none", borderRadius: 5, cursor: "pointer", fontSize: 17, padding: "3px 6px" }}>{g.icon}</button>
          ))}
        </div>
      )}
      <div style={{ overflowY: "auto", padding: "6px 8px", flex: 1, minHeight: 120 }}>
        {!index && <div style={{ ...MONO, color: T.textFaint, fontSize: 13, padding: 12 }}>Loading emoji…</div>}
        {recentItems.length > 0 && (<>
          <div style={{ ...MONO, fontSize: 11, color: T.textFaint, padding: "2px 4px" }}>Recently used</div>
          <div style={{ display: "flex", flexWrap: "wrap", marginBottom: 6 }}>{recentItems.map(cell)}</div>
          <div style={{ ...MONO, fontSize: 11, color: T.textFaint, padding: "2px 4px" }}>{GROUPS.find(g => g.id === group)?.label}</div>
        </>)}
        <div style={{ display: "flex", flexWrap: "wrap" }}>{shown.map(cell)}</div>
        {index && query.trim() && shown.length === 0 && <div style={{ ...MONO, color: T.textFaint, fontSize: 13, padding: 12 }}>No emoji match "{query}".</div>}
      </div>
      <div style={{ ...MONO, fontSize: 12, color: T.textFaint, padding: "5px 12px", borderTop: `1px solid ${T.borderFaint}`, minHeight: 18 }}>
        {hover ? `${hover.char}  ${hover.codes[0] ? ":" + hover.codes[0] + ":" : hover.name}` : "Type :name in a message to complete emoji"}
      </div>
    </div>
  );
}
