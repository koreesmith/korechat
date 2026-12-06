import { useState } from "react";
import { MoveAPI } from "../api.js";

const LABEL = {
  found: "in the directory", not_found: "not in the directory", not_allowed: "the directory does not allow them in",
  error: "could not be checked", not_checked: "not checked (too many accounts)",
};

// Admin panel: look at which local accounts the directory knows, then move the
// chosen ones. Names are matched by username only, so the administrator is
// asked to confirm that they are the same people.
export function DirectoryMoveAdmin({ T, MONO }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState(null);
  const [picked, setPicked] = useState({});
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [result, setResult] = useState(null);
  const [truncated, setTruncated] = useState(false);

  const movable = r => r.status === "found" && !r.self && !r.last_local_admin;
  const look = async () => {
    setBusy("look"); setErr(""); setResult(null); setConfirm(false);
    try {
      const d = await MoveAPI.preview();
      setRows(d.accounts); setTruncated(!!d.truncated);
      setPicked(Object.fromEntries(d.accounts.filter(movable).map(r => [r.id, true])));
    } catch (e) { setErr(e.message); }
    finally { setBusy(""); }
  };
  const chosen = (rows || []).filter(r => picked[r.id] && movable(r));
  const run = async () => {
    setBusy("move"); setErr("");
    try {
      setResult(await MoveAPI.move(chosen.map(r => r.id)));
      setRows(null);
    } catch (e) { setErr(e.message); }
    finally { setBusy(""); }
  };
  const btn = { ...MONO, background: "transparent", border: `1px solid ${T.border}`, borderRadius: 6, color: T.textDim, padding: "6px 12px", fontSize: 12, cursor: "pointer" };
  if (!open) return <button onClick={() => { setOpen(true); look(); }} style={{ ...btn, marginTop: 12, marginLeft: 8 }}>Move local accounts to the directory…</button>;
  return (
    <div data-testid="directory-move-admin" style={{ marginTop: 14, paddingTop: 12, borderTop: `1px solid ${T.border}` }}>
      <div style={{ fontWeight: 600, color: T.textBright, fontSize: 14 }}>Move local accounts to the directory</div>
      <div style={{ fontSize: 13, color: T.textDim, lineHeight: 1.5, marginTop: 4 }}>
        A moved account keeps its networks, history and settings. It loses its KoreChat password and its passkeys, is signed out, and signs in with the directory password from then on. Each person can also do this themselves in Settings.
      </div>
      {busy === "look" && <div style={{ fontSize: 13, color: T.textFaint, marginTop: 8 }}>Asking the directory about each account…</div>}
      {err && <div role="alert" style={{ color: T.red, fontSize: 13, marginTop: 8 }}>{err}</div>}
      {rows && (
        <>
          <div style={{ marginTop: 10, maxHeight: 320, overflowY: "auto", border: `1px solid ${T.border}`, borderRadius: 6 }}>
            {rows.map(r => (
              <label key={r.id} data-testid="move-row" style={{ display: "flex", gap: 8, alignItems: "baseline", padding: "6px 10px", fontSize: 13, color: movable(r) ? T.text : T.textFaint, borderBottom: `1px solid ${T.border}` }}>
                <input type="checkbox" aria-label={`Move ${r.username}`} disabled={!movable(r)} checked={!!picked[r.id] && movable(r)} onChange={e => setPicked({ ...picked, [r.id]: e.target.checked })} />
                <span style={{ ...MONO }}>{r.username}</span>
                <span style={{ color: T.textFaint }}>
                  {r.self ? "this is you: move your own account in Settings"
                    : r.last_local_admin && r.status === "found" ? "the last local administrator: keep one who can sign in when the directory is down"
                    : r.status === "error" && r.detail ? r.detail : LABEL[r.status] || r.status}
                  {r.status === "found" && r.role_after && r.role_after !== r.role && <span style={{ color: T.amber }}> · role {r.role} becomes {r.role_after}</span>}
                  {r.disabled && " · switched off"}
                </span>
              </label>
            ))}
            {rows.length === 0 && <div style={{ padding: 10, fontSize: 13, color: T.textFaint }}>There are no local accounts.</div>}
          </div>
          {truncated && <div style={{ fontSize: 12, color: T.amber, marginTop: 4 }}>Only the first 500 accounts were checked.</div>}
          <label style={{ display: "flex", gap: 8, alignItems: "flex-start", marginTop: 10, fontSize: 13, color: T.text }}>
            <input type="checkbox" aria-label="Same people" checked={confirm} onChange={e => setConfirm(e.target.checked)} style={{ marginTop: 3 }} />
            <span>I confirm that each chosen account and the directory account with the same name are the same person. KoreChat matches them by username only.</span>
          </label>
        </>
      )}
      {result && (
        <div data-testid="move-result" style={{ marginTop: 10, fontSize: 13, lineHeight: 1.6, color: T.text }}>
          {result.moved.length > 0 ? <div style={{ color: T.green }}>Moved: {result.moved.join(", ")}</div> : <div>Nobody was moved.</div>}
          {result.skipped.map(s => <div key={s.username} style={{ color: T.textFaint }}>Skipped {s.username}: {s.reason}</div>)}
        </div>
      )}
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        {rows && <button onClick={run} disabled={!confirm || chosen.length === 0 || !!busy}
          style={{ ...btn, color: (!confirm || chosen.length === 0) ? T.textFaint : T.accent, borderColor: (!confirm || chosen.length === 0) ? T.border : T.accent, fontWeight: 700 }}>
          {busy === "move" ? "Moving…" : `Move ${chosen.length} account${chosen.length === 1 ? "" : "s"}`}
        </button>}
        <button onClick={look} disabled={!!busy} style={btn}>Look again</button>
        <button onClick={() => { setOpen(false); setRows(null); setResult(null); }} disabled={busy === "move"} style={btn}>Close</button>
      </div>
    </div>
  );
}
