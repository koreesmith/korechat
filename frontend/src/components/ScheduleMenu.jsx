import { useCallback, useEffect, useState } from "react";
import { useTheme } from "../theme.jsx";
import { MONO } from "../helpers.jsx";
import { API } from "../api.js";
import { localZone, needsAttention, parseLocal, quickChoices, statusText, toLocalInput } from "../schedule.js";

const isChannel = t => /^[#&!+]/.test(t || "");

// The clock next to Send: write now, send later. compose() turns what is in the
// box into { text, action } or { error }; done() clears the box.
export function ScheduleMenu({ netId, target, compose, done, disabled, networkNames, canSchedule }) {
  const T = useTheme();
  const tz = localZone();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState(null);
  const [panel, setPanel] = useState(false);
  const [at, setAt] = useState("");
  const [hold, setHold] = useState(false);
  const [latest, setLatest] = useState("");
  const [onLatest, setOnLatest] = useState("send");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const dm = !isChannel(target);

  const reload = useCallback(async () => { const r = await API.scheduledList(); if (r) setList(r); return r; }, []);
  useEffect(() => { reload(); }, [reload]);

  const openMenu = () => {
    setErr(""); setOpen(o => !o); reload();
    const first = quickChoices(Date.now(), tz)[0];
    setAt(a => a || toLocalInput(first.at, tz));
  };

  const submit = async (when) => {
    setErr("");
    const c = compose();
    if (c.error) { setErr(c.error); return; }
    const body = { network_id: netId, target, text: c.text, action: c.action, due_at: new Date(when).toISOString(), tz };
    if (hold && dm) {
      const l = parseLocal(latest, tz);
      if (!l) { setErr("Choose the latest time."); return; }
      Object.assign(body, { when_back: true, latest_at: new Date(l).toISOString(), on_latest: onLatest });
    }
    setBusy(true);
    const r = await API.scheduledSave(null, body);
    setBusy(false);
    if (!r.ok) { setErr(r.error || "Could not schedule it."); return; }
    done();
    setOpen(false); setHold(false);
    reload();
  };
  const pickedAt = () => parseLocal(at, tz);
  const choose = ms => {
    if (hold && dm) { setAt(toLocalInput(ms, tz)); setLatest(l => l || toLocalInput(ms + 12 * 3600000, tz)); return; }
    submit(ms);
  };

  const waiting = list?.messages?.filter(m => ["waiting", "sending", "missed", "failed"].includes(m.status)) || [];
  const attention = needsAttention(list?.messages).length > 0;
  const field = { background: T.bgInput, border: `1px solid ${T.border}`, color: T.text, borderRadius: 5, padding: "8px", fontSize: 14, minHeight: 40, boxSizing: "border-box", maxWidth: "100%" };
  const pill = { ...MONO, background: T.border, border: "none", color: T.text, borderRadius: 16, padding: "8px 14px", fontSize: 13, cursor: "pointer", minHeight: 40 };

  return (
    <>
      <button type="button" title="Send later" aria-label="Send later" data-testid="schedule" onMouseDown={e => e.preventDefault()}
        disabled={disabled || !canSchedule} onClick={openMenu}
        style={{ background: "transparent", border: "none", color: attention ? T.red : "inherit", cursor: disabled ? "default" : "pointer", minWidth: 40, minHeight: 40, borderRadius: 6, padding: "4px 8px", position: "relative", flexShrink: 0, opacity: disabled ? 0.4 : 0.8, display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>
        {waiting.length > 0 && <span style={{ position: "absolute", top: 0, right: 0, background: attention ? T.red : T.accent, color: "#0a1628", borderRadius: 8, fontSize: 10, fontWeight: 700, minWidth: 16, height: 16, lineHeight: "16px", textAlign: "center" }}>{waiting.length}</span>}
      </button>

      {open && (
        <div role="dialog" aria-label="Send later" data-testid="schedule-menu" onClick={e => e.stopPropagation()}
          style={{ position: "fixed", right: 8, left: 8, marginLeft: "auto", maxWidth: 380, bottom: "calc(var(--kc-kb, 0px) + 72px)", zIndex: 240, background: T.bgPanel, border: `1px solid ${T.border}`, borderRadius: 12, boxShadow: "0 8px 30px #0008", padding: 14, color: T.text, maxHeight: "70vh", overflowY: "auto" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
            <div style={{ ...MONO, fontWeight: 700, color: T.textBright, fontSize: 14 }}>Send later</div>
            <button onClick={() => setOpen(false)} aria-label="Close" style={{ background: "none", border: "none", color: T.textDim, fontSize: 18, cursor: "pointer", minWidth: 40, minHeight: 40 }}>✕</button>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
            {quickChoices(Date.now(), tz).map(q => <button key={q.label} type="button" disabled={busy} onClick={() => choose(q.at)} style={pill}>{q.label}</button>)}
          </div>
          <label style={{ display: "block", fontSize: 12, color: T.textFaint, marginBottom: 4 }}>{hold && dm ? "Not before" : "Or pick a date and time"}</label>
          <input type="datetime-local" aria-label="Date and time" value={at} onChange={e => setAt(e.target.value)} style={{ ...field, width: "100%" }}/>
          <div style={{ fontSize: 11, color: T.textFaint, margin: "4px 0 10px" }}>Your time zone{tz ? `: ${tz}` : ""}</div>

          {dm && (
            <div style={{ borderTop: `1px solid ${T.borderFaint}`, paddingTop: 10, marginBottom: 10 }}>
              <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14, minHeight: 32 }}>
                <input type="checkbox" checked={hold} onChange={e => { setHold(e.target.checked); if (e.target.checked && !latest) { const t = pickedAt(); setLatest(toLocalInput((t || Date.now()) + 12 * 3600000, tz)); } }}/>
                Hold it until {target} is back
              </label>
              {hold && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 6 }}>
                  <label style={{ fontSize: 12, color: T.textFaint }}>Latest time</label>
                  <input type="datetime-local" aria-label="Latest time" value={latest} onChange={e => setLatest(e.target.value)} style={{ ...field, width: "100%" }}/>
                  <select aria-label="At the latest time" value={onLatest} onChange={e => setOnLatest(e.target.value)} style={field}>
                    <option value="send">Then send it anyway</option>
                    <option value="drop">Then drop it</option>
                  </select>
                </div>
              )}
            </div>
          )}

          {err && <div role="alert" style={{ color: T.red, fontSize: 13, marginBottom: 8 }}>{err}</div>}
          <div style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
            <button type="button" onClick={() => { setOpen(false); setPanel(true); reload(); }} style={{ ...pill, background: "none", border: `1px solid ${T.border}` }}>
              Waiting messages{waiting.length ? ` (${waiting.length})` : ""}
            </button>
            <button type="button" data-testid="schedule-go" disabled={busy || !pickedAt()} onClick={() => submit(pickedAt())}
              style={{ ...pill, background: T.accent, color: "#0a1628", fontWeight: 700, opacity: pickedAt() ? 1 : 0.5 }}>Schedule</button>
          </div>
        </div>
      )}

      {panel && <WaitingPanel T={T} tz={tz} list={list} reload={reload} networkNames={networkNames} onClose={() => setPanel(false)}/>}
    </>
  );
}

// Every waiting message: edit it, send it now, or cancel it. Also the choice
// for what happens to one that was due while the server was not running.
function WaitingPanel({ T, tz, list, reload, networkNames, onClose }) {
  const [editing, setEditing] = useState(null); // { id, text, at }
  const [err, setErr] = useState("");
  useEffect(() => { const t = setInterval(reload, 15000); return () => clearInterval(t); }, [reload]);
  const msgs = list?.messages || [];
  const act = async f => { setErr(""); const ok = await f(); if (ok === false) setErr("That did not work. It may already have gone out."); reload(); };
  const save = async m => {
    const due = parseLocal(editing.at, tz);
    if (!due) { setErr("Choose a date and time."); return; }
    const body = { text: editing.text, action: m.action, due_at: new Date(due).toISOString(), tz, when_back: m.when_back, latest_at: m.latest_at, on_latest: m.on_latest };
    const r = await API.scheduledSave(m.id, body);
    if (!r.ok) { setErr(r.error || "Could not save it."); return; }
    setEditing(null); setErr(""); reload();
  };
  const btn = { ...MONO, background: "none", border: `1px solid ${T.border}`, color: T.textDim, borderRadius: 14, padding: "6px 12px", fontSize: 12, cursor: "pointer", minHeight: 36 };
  const field = { background: T.bgInput, border: `1px solid ${T.border}`, color: T.text, borderRadius: 5, padding: "8px", fontSize: 14, boxSizing: "border-box", width: "100%" };
  return (
    <div role="dialog" aria-modal="true" aria-label="Waiting messages" onClick={onClose}
      style={{ position: "fixed", inset: 0, zIndex: 300, background: "#0008", display: "flex", alignItems: "center", justifyContent: "center", padding: 12 }}>
      <div onClick={e => e.stopPropagation()} data-testid="waiting-panel"
        style={{ background: T.bgPanel, border: `1px solid ${T.border}`, borderRadius: 10, width: "100%", maxWidth: 460, maxHeight: "90vh", overflowY: "auto", padding: "16px 18px", color: T.text }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 8 }}>
          <div style={{ ...MONO, fontSize: 15, fontWeight: 700, color: T.textBright }}>Waiting messages</div>
          <button onClick={onClose} aria-label="Close" style={{ background: "none", border: "none", color: T.textDim, fontSize: 18, cursor: "pointer", minWidth: 40, minHeight: 40 }}>✕</button>
        </div>
        {msgs.length === 0 && <div style={{ fontSize: 14, color: T.textFaint, padding: "12px 0" }}>Nothing is waiting. Use the clock next to Send to write a message now and send it later.</div>}
        {err && <div role="alert" style={{ color: T.red, fontSize: 13, marginBottom: 8 }}>{err}</div>}
        {msgs.map(m => {
          const live = ["waiting", "missed", "failed"].includes(m.status);
          const attention = m.status === "missed" || m.status === "failed";
          return (
            <div key={m.id} data-testid="waiting-item" style={{ borderTop: `1px solid ${T.borderFaint}`, padding: "10px 0" }}>
              <div style={{ ...MONO, fontSize: 12, color: T.textFaint }}>{m.action ? "/me to " : "To "}{m.target}{networkNames?.[m.network_id] ? ` on ${networkNames[m.network_id]}` : ""}</div>
              {editing?.id === m.id ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 8, margin: "6px 0" }}>
                  <input aria-label="Message" value={editing.text} maxLength={400} onChange={e => setEditing({ ...editing, text: e.target.value })} style={field}/>
                  <input type="datetime-local" aria-label="Date and time" value={editing.at} onChange={e => setEditing({ ...editing, at: e.target.value })} style={field}/>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button onClick={() => save(m)} style={{ ...btn, background: T.accent, color: "#0a1628", border: "none", fontWeight: 700 }}>Save</button>
                    <button onClick={() => { setEditing(null); setErr(""); }} style={btn}>Cancel</button>
                  </div>
                </div>
              ) : (
                <>
                  <div style={{ fontSize: 14, margin: "3px 0", wordBreak: "break-word" }}>{m.text}</div>
                  <div style={{ fontSize: 12, color: attention ? T.red : T.textDim }}>{statusText(m, tz)}</div>
                  {live && (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
                      <button onClick={() => act(() => API.scheduledSendNow(m.id))} style={btn}>Send now</button>
                      <button onClick={() => setEditing({ id: m.id, text: m.text, at: toLocalInput(Math.max(Date.parse(m.due_at), Date.now() + 3600000 * (attention ? 1 : 0)), tz) })} style={btn}>Edit</button>
                      <button onClick={() => act(() => API.scheduledDelete(m.id))} style={{ ...btn, color: T.red }}>Cancel</button>
                    </div>
                  )}
                  {!live && m.status !== "sending" && (
                    <div style={{ marginTop: 6 }}><button onClick={() => act(() => API.scheduledDelete(m.id))} style={btn}>Clear</button></div>
                  )}
                </>
              )}
            </div>
          );
        })}
        <div style={{ borderTop: `1px solid ${T.borderFaint}`, paddingTop: 12, marginTop: 4 }}>
          <label style={{ fontSize: 13, display: "block", marginBottom: 4 }}>If the server was not running when one was due</label>
          <select aria-label="Messages missed during downtime" value={list?.late_policy || "flag"}
            onChange={async e => { await API.scheduledPolicy(e.target.value); reload(); }} style={field}>
            <option value="flag">Keep it here and let me decide</option>
            <option value="send">Send it late</option>
          </select>
          <div style={{ fontSize: 11, color: T.textFaint, marginTop: 6 }}>
            Up to {list?.max || 50} messages, up to {list?.max_days || 90} days ahead. If the network is down when one is due, it is tried for 15 minutes and then reported here.
          </div>
        </div>
      </div>
    </div>
  );
}
