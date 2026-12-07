import { useCallback, useEffect, useState } from "react";
import { PasskeyAPI } from "../api.js";
import { assertionAnswer, creationOptions, passkeyErrorText, registrationAnswer, supported } from "../passkeys.js";

const when = iso => { try { return new Date(iso).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" }); } catch { return ""; } };

// Settings card: sign in with a passkey instead of typing a password.
export function PasskeySettings({ T, MONO }) {
  const [info, setInfo] = useState(null);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(null); // { id, name }
  const [removing, setRemoving] = useState(null);

  const load = useCallback(async () => {
    try { setInfo(await PasskeyAPI.list()); } catch (e) { setErr(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (!info) return err ? <div role="alert" style={{ color: T.red, fontSize: 13 }}>{err}</div> : null;
  if (!info.available || !info.allowed) return null; // not set up on this server, or directory sign-in is off for a directory account
  const canUse = supported();

  const add = async () => {
    setErr(""); setNote(""); setBusy(true);
    try {
      const begin = await PasskeyAPI.registerBegin(password);
      let cred;
      try { cred = await navigator.credentials.create(creationOptions(begin.options)); }
      catch (e) { throw Object.assign(new Error(passkeyErrorText(e)), { shown: true }); }
      if (!cred) throw Object.assign(new Error("No passkey was made."), { shown: true });
      await PasskeyAPI.registerFinish(name.trim() || "Passkey", registrationAnswer(cred));
      setAdding(false); setName(""); setPassword("");
      setNote("Passkey added. You can now sign in with it.");
      await load();
    } catch (e) { setErr(e.message); }
    finally { setBusy(false); setPassword(""); }
  };

  const save = async () => {
    setErr(""); setBusy(true);
    try { await PasskeyAPI.rename(editing.id, editing.name); setEditing(null); await load(); }
    catch (e) { setErr(e.message); } finally { setBusy(false); }
  };

  const remove = async id => {
    setErr(""); setNote(""); setBusy(true);
    try { await PasskeyAPI.remove(id); setRemoving(null); setNote("Passkey removed."); await load(); }
    catch (e) { setErr(e.message); } finally { setBusy(false); }
  };

  const btn = (primary, disabled) => ({
    ...MONO, padding: "7px 14px", borderRadius: 5, fontSize: 13, fontWeight: 700, cursor: disabled ? "default" : "pointer", minHeight: 36,
    background: primary && !disabled ? T.accentBg2 : T.bg, border: `1px solid ${primary && !disabled ? T.accent : T.border}`,
    color: primary && !disabled ? T.accent : T.textFaint, opacity: disabled ? 0.6 : 1,
  });
  const input = { background: T.bg, border: `1px solid ${T.border}`, borderRadius: 6, color: T.text, padding: "8px 10px", fontSize: 14, outline: "none", width: "100%", boxSizing: "border-box" };

  return (
    <div data-testid="passkeys" style={{ background: T.bg, borderRadius: 8, border: `1px solid ${T.border}`, padding: "16px 18px", marginTop: 20 }}>
      <div style={{ ...MONO, fontSize: 14, fontWeight: 700, color: T.textBright, marginBottom: 4 }}>Passkeys</div>
      <div style={{ fontSize: 13, color: T.textFaint, lineHeight: 1.5, marginBottom: 12 }}>
        Sign in with your fingerprint, face, PIN or a security key instead of a password. {info.directory ? "Your directory password keeps working." : "Your password keeps working."}
      </div>

      {info.passkeys.length === 0 && <div style={{ fontSize: 13, color: T.textDim, marginBottom: 10 }}>You have no passkeys yet.</div>}
      {info.passkeys.map(p => (
        <div key={p.id} data-testid="passkey-row" style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", padding: "8px 0", borderTop: `1px solid ${T.borderFaint}` }}>
          <div style={{ flex: 1, minWidth: 140 }}>
            {editing && editing.id === p.id ? (
              <input aria-label="Passkey name" value={editing.name} maxLength={40} autoFocus style={input}
                onChange={e => setEditing({ id: p.id, name: e.target.value })} onKeyDown={e => { if (e.key === "Enter") save(); if (e.key === "Escape") setEditing(null); }} />
            ) : (
              <>
                <div style={{ fontSize: 14, color: T.textBright, wordBreak: "break-word" }}>{p.name}{p.synced ? " (synced)" : ""}</div>
                <div style={{ fontSize: 12, color: T.textFaint }}>Added {when(p.created_at)} · {p.last_used_at ? `last used ${when(p.last_used_at)}` : "never used"}</div>
              </>
            )}
          </div>
          {editing && editing.id === p.id ? (
            <>
              <button onClick={save} disabled={busy} style={btn(true, busy)}>Save</button>
              <button onClick={() => setEditing(null)} style={btn(false, false)}>Cancel</button>
            </>
          ) : removing === p.id ? (
            <>
              <span style={{ fontSize: 13, color: T.red }}>Remove it?</span>
              <button onClick={() => remove(p.id)} disabled={busy} style={{ ...btn(false, busy), color: T.red, borderColor: T.redBorder }}>Remove</button>
              <button onClick={() => setRemoving(null)} style={btn(false, false)}>Keep</button>
            </>
          ) : (
            <>
              <button onClick={() => setEditing({ id: p.id, name: p.name })} style={btn(false, false)} aria-label={`Rename ${p.name}`}>Rename</button>
              <button onClick={() => setRemoving(p.id)} style={btn(false, false)} aria-label={`Remove ${p.name}`}>Remove</button>
            </>
          )}
        </div>
      ))}

      {!canUse && <div style={{ fontSize: 13, color: T.textDim, marginTop: 8 }}>This browser cannot make passkeys (it needs https and a recent browser).</div>}
      {canUse && !adding && info.passkeys.length < info.max && (
        <button onClick={() => { setAdding(true); setErr(""); setNote(""); }} style={{ ...btn(true, false), marginTop: 10 }}>Add a passkey</button>
      )}
      {canUse && !adding && info.passkeys.length >= info.max && <div style={{ fontSize: 13, color: T.textDim, marginTop: 8 }}>You have the most passkeys allowed. Remove one to add another.</div>}
      {canUse && adding && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 10 }}>
          <label style={{ fontSize: 12, color: T.textMono, ...MONO }}>Name (so you can tell them apart)
            <input value={name} maxLength={40} onChange={e => setName(e.target.value)} placeholder="Work laptop" style={{ ...input, marginTop: 4 }} />
          </label>
          <label style={{ fontSize: 12, color: T.textMono, ...MONO }}>{info.directory ? "Your directory password, to confirm it is you" : "Your password, to confirm it is you"}
            <input type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} style={{ ...input, marginTop: 4 }}
              onKeyDown={e => e.key === "Enter" && password && !busy && add()} />
          </label>
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={add} disabled={!password || busy} style={btn(true, !password || busy)}>{busy ? "Waiting for your device…" : "Continue"}</button>
            <button onClick={() => { setAdding(false); setPassword(""); setErr(""); }} disabled={busy} style={btn(false, busy)}>Cancel</button>
          </div>
        </div>
      )}
      {err && <div role="alert" style={{ ...MONO, fontSize: 13, marginTop: 10, color: T.red }}>{err}</div>}
      {note && <div role="status" style={{ ...MONO, fontSize: 13, marginTop: 10, color: T.green || T.accent }}>{note}</div>}
    </div>
  );
}
