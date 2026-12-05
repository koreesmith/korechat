import { useEffect, useMemo, useRef, useState } from "react";
import { useTheme } from "../theme.jsx";
import { MONO } from "../helpers.jsx";
import { Avatar } from "./Avatar.jsx";
import { mentionsNick } from "../mentions.js";
import { bodyText, describe, friendlyTime, groupResults, parseSearch, sinceFor, snippet, toLogParams } from "../searchQuery.js";

const PAGE = 50;
const RANGES = [["", "Any time"], ["day", "Past day"], ["week", "Past week"], ["month", "Past month"], ["year", "Past year"]];
const TYPES = ["", "PRIVMSG", "NOTICE", "JOIN", "PART", "QUIT", "KICK", "MODE", "TOPIC"];

// Search across everything the bouncer has saved. Normal mode speaks in
// people and conversations; Advanced shows the raw log rows.
export function SearchPanel({ preset, networks, networkOrder, myNick, activeNet, activeChan, onClose, onOpen, onOpenLogTools }) {
  const T = useTheme();
  const [query, setQuery] = useState("");
  const [advanced, setAdvanced] = useState(() => localStorage.getItem("kc_search_advanced") === "1");
  const [here, setHere] = useState(false);          // only this conversation
  const [networkId, setNetworkId] = useState("");
  const [range, setRange] = useState("");
  const [mentions, setMentions] = useState(preset === "mentions");
  const [activity, setActivity] = useState(false);
  const [type, setType] = useState("");
  const [state, setState] = useState({ entries: [], total: 0, loading: false, error: "", searched: false });
  const inputRef = useRef(null);
  const reqRef = useRef(0);

  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => { localStorage.setItem("kc_search_advanced", advanced ? "1" : "0"); }, [advanced]);

  const netList = useMemo(() => networkOrder.map(id => ({ id, name: networks[id]?.name || id })).filter(n => networks[n.id]), [networks, networkOrder]);
  const parsed = useMemo(() => parseSearch(query, netList), [query, netList]);
  const hasCriteria = !!(parsed.text || parsed.from || parsed.inWhere || parsed.before || parsed.after || mentions || range || here || networkId || (advanced && type));
  const scope = here && activeNet && activeChan ? { netId: activeNet, chan: activeChan === "*status*" ? "" : activeChan } : null;

  const run = (offset, append) => {
    const id = ++reqRef.current;
    setState(s => ({ ...s, loading: true, error: "", ...(append ? {} : { entries: [] }) }));
    const p = toLogParams(parsed, { networkId, scope, mentions, includeActivity: activity || advanced, type: advanced ? type : "", since: sinceFor(range), limit: PAGE, offset });
    fetch(`/api/v1/logs?${p}`, { credentials: "include" })
      .then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then(res => {
        if (id !== reqRef.current) return;
        let entries = res.entries || [];
        // The server finds lines containing the nick; keep whole-word mentions.
        if (mentions) entries = entries.filter(e => mentionsNick(e.text, myNick[e.network_id] || ""));
        setState(s => ({ entries: append ? [...s.entries, ...entries] : entries, total: res.total || 0, loading: false, error: "", searched: true, offset }));
      })
      .catch(() => { if (id === reqRef.current) setState(s => ({ ...s, loading: false, error: "The search could not be completed. Try again." })); });
  };

  // Search as the user types, after a short pause.
  useEffect(() => {
    if (!hasCriteria) { reqRef.current++; setState({ entries: [], total: 0, loading: false, error: "", searched: false }); return; }
    const t = setTimeout(() => run(0, false), 300);
    return () => clearTimeout(t);
  }, [query, networkId, range, mentions, activity, type, here, advanced]); // eslint-disable-line react-hooks/exhaustive-deps

  const groups = useMemo(() => groupResults(state.entries, id => networks[id]?.name || id), [state.entries, networks]);
  const more = state.entries.length < state.total;
  const terms = parsed.text;

  const sel = { ...MONO, background: T.bgInput, border: `1px solid ${T.border}`, color: T.text, borderRadius: 5, padding: "5px 8px", fontSize: 13 };
  const check = (label, val, set) => (
    <label style={{ ...MONO, fontSize: 13, color: T.textDim, display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
      <input type="checkbox" checked={val} onChange={e => set(e.target.checked)} /> {label}
    </label>
  );

  return (
    <div style={{ position: "fixed", inset: 0, background: "#00000088", zIndex: 300, display: "flex", alignItems: "flex-start", justifyContent: "center", paddingTop: "6vh" }}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-label="Search" onKeyDown={e => { if (e.key === "Escape") onClose(); }}
        style={{ background: T.bgPanel, border: `1px solid ${T.border}`, borderRadius: 10, width: "min(860px,96vw)", maxHeight: "88vh", display: "flex", flexDirection: "column", boxShadow: "0 20px 60px rgba(0,0,0,0.5)", overflow: "hidden" }}>

        <div style={{ padding: "14px 16px 10px", borderBottom: `1px solid ${T.borderFaint}`, flexShrink: 0 }}>
          <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
            <span style={{ fontSize: 18, color: T.textFaint }}>{preset === "mentions" ? "@" : "🔍"}</span>
            <input ref={inputRef} value={query} onChange={e => setQuery(e.target.value)}
              placeholder={preset === "mentions" ? "Everything that mentions you. Add words to narrow it" : "Search your conversations. Try  from:alice  in:#dev  after:2026-01-01"}
              style={{ flex: 1, background: "transparent", border: "none", outline: "none", color: T.text, fontSize: 17, fontFamily: "inherit", caretColor: T.accent }} />
            <button onClick={onClose} aria-label="Close search" style={{ background: "transparent", border: "none", color: T.textFaint, fontSize: 22, cursor: "pointer", lineHeight: 1 }}>×</button>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px 14px", alignItems: "center", marginTop: 10 }}>
            {activeNet && activeChan && check(`Only in ${activeChan === "*status*" ? "this server window" : activeChan}`, here, setHere)}
            <select aria-label="Network" value={networkId} onChange={e => setNetworkId(e.target.value)} style={sel}>
              <option value="">All networks</option>
              {netList.map(n => <option key={n.id} value={n.id}>{n.name}</option>)}
            </select>
            <select aria-label="Time" value={range} onChange={e => setRange(e.target.value)} style={sel}>
              {RANGES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            {check("Mentions of me", mentions, setMentions)}
            {!advanced && check("Include joins and leaves", activity, setActivity)}
            {advanced && (
              <select aria-label="Message type" value={type} onChange={e => setType(e.target.value)} style={sel}>
                {TYPES.map(t => <option key={t} value={t}>{t || "Any type"}</option>)}
              </select>
            )}
            <span style={{ flex: 1 }} />
            {check("Advanced", advanced, setAdvanced)}
          </div>
          {(parsed.chips.length > 0 || parsed.notes.length > 0) && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 10 }}>
              {parsed.chips.map(c => <span key={c.key + c.label} style={{ ...MONO, fontSize: 12, background: T.accentBg, color: T.accent, borderRadius: 10, padding: "2px 9px" }}>{c.label}</span>)}
              {parsed.notes.map(n => <span key={n} style={{ ...MONO, fontSize: 12, color: T.amber || T.accent }}>{n}</span>)}
            </div>
          )}
        </div>

        <div style={{ overflowY: "auto", flex: 1, minHeight: 160 }}>
          {preset === "mentions" && <div style={{ ...MONO, padding: "10px 18px 0", fontSize: 13, fontWeight: 700, color: T.textDim }}>Mentions of you, newest first</div>}
          {!state.searched && !state.loading && (
            <div style={{ ...MONO, padding: "40px 24px", color: T.textFaint, fontSize: 14, lineHeight: 1.7 }}>
              Type to search everything saved from your conversations.<br />
              Narrow it with <b>from:</b> a person, <b>in:</b> a channel or person, <b>on:</b> a network, and <b>before:</b> or <b>after:</b> a date.
            </div>
          )}
          {state.error && <div style={{ ...MONO, padding: "24px", color: T.red || "#f66", fontSize: 14 }}>{state.error}</div>}
          {state.searched && !state.loading && !state.error && state.entries.length === 0 && (
            <div style={{ ...MONO, padding: "40px 24px", color: T.textFaint, fontSize: 14 }}>
              No messages found.{!activity && !advanced ? " Joins and leaves are left out unless you include them." : ""}
            </div>
          )}
          {state.searched && state.entries.length > 0 && (
            <div style={{ ...MONO, padding: "10px 18px 0", fontSize: 12, color: T.textFaint }}>
              {state.total.toLocaleString()} {state.total === 1 ? "result" : "results"}
            </div>
          )}
          {groups.map(g => (
            <div key={g.key} style={{ padding: "8px 0" }}>
              <div style={{ ...MONO, padding: "6px 18px", fontSize: 12, fontWeight: 700, color: T.textDim, textTransform: g.kind === "channel" ? "none" : "none" }}>
                {g.label} <span style={{ fontWeight: 400, color: T.textFaint }}>· {g.network} · {g.entries.length}</span>
              </div>
              {g.entries.map(e => {
                const d = describe(e);
                return (
                  <div key={e.id} role="button" tabIndex={0} data-result={e.id}
                    onClick={() => onOpen(e)} onKeyDown={ev => { if (ev.key === "Enter") onOpen(e); }}
                    style={{ display: "flex", gap: 12, padding: "8px 18px", cursor: "pointer" }}
                    onMouseEnter={ev => (ev.currentTarget.style.background = T.msgHover || T.border)}
                    onMouseLeave={ev => (ev.currentTarget.style.background = "transparent")}>
                    <Avatar nick={e.nick || "?"} size={30} netId={e.network_id} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", gap: 8, alignItems: "baseline" }}>
                        <span style={{ fontWeight: 700, fontSize: 14, color: T.textBright }}>{e.nick || "server"}</span>
                        <span style={{ fontSize: 12, color: T.textFaint }}>{friendlyTime(e.timestamp)}</span>
                        {d.kind !== "message" && <span style={{ ...MONO, fontSize: 11, color: T.textFaint, border: `1px solid ${T.borderFaint}`, borderRadius: 8, padding: "0 6px" }}>{d.label}</span>}
                      </div>
                      <div style={{ fontSize: 14, color: T.text, lineHeight: 1.5, overflowWrap: "anywhere" }}>
                        {snippet(bodyText(e), terms).map((p, i) => p.hit
                          ? <mark key={i} style={{ background: T.accentBg, color: T.accent, borderRadius: 2, padding: "0 1px" }}>{p.t}</mark>
                          : <span key={i}>{p.t}</span>)}
                      </div>
                      {advanced && (
                        <div style={{ ...MONO, fontSize: 11, color: T.textFaint, marginTop: 3, wordBreak: "break-all" }}>
                          {e.type} · {e.timestamp}{e.msgid ? ` · msgid ${e.msgid}` : ""}{e.target ? ` · target ${e.target}` : ""}{e.channel ? ` · channel ${e.channel}` : ""} · id {e.id}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
          {state.loading && <div style={{ ...MONO, padding: "14px 18px", color: T.textFaint, fontSize: 13 }}>Searching…</div>}
          {!state.loading && more && (
            <div style={{ padding: "8px 18px 16px" }}>
              <button onClick={() => run(state.entries.length, true)}
                style={{ ...MONO, background: "none", border: `1px solid ${T.border}`, color: T.textDim, borderRadius: 5, padding: "6px 14px", cursor: "pointer", fontSize: 13 }}>
                Show more results
              </button>
            </div>
          )}
        </div>

        <div style={{ ...MONO, padding: "8px 16px", borderTop: `1px solid ${T.borderFaint}`, fontSize: 12, color: T.textFaint, display: "flex", gap: 14, flexShrink: 0 }}>
          <span>Click a result to open it in the conversation</span>
          <span style={{ flex: 1 }} />
          <a href="#logs" onClick={e => { e.preventDefault(); onOpenLogTools(); }} style={{ color: T.accent, textDecoration: "none" }}>Export or clear logs</a>
        </div>
      </div>
    </div>
  );
}
