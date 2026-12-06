import { useEffect, useState } from "react";
import { MoveAPI } from "../api.js";

const dismissKey = id => `kc-move-dismissed-${id}`;

// Settings card, also used in the offer window: move this local account to the
// person's directory account. Both passwords are needed, because a directory
// account with the same name is not proof of being the same person.
export function DirectoryMove({ T, MONO, onClose }) {
  const [offer, setOffer] = useState(null);
  const [local, setLocal] = useState("");
  const [dir, setDir] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");
  useEffect(() => { MoveAPI.offer().then(setOffer).catch(() => setOffer({ available: false })); }, []);
  if (done) return <div data-testid="move-done" style={{ color: T.green, fontSize: 14 }}>{done}</div>;
  if (!offer || !offer.available) return null;

  const go = async () => {
    setErr(""); setBusy(true);
    try {
      const r = await MoveAPI.moveMine(local, dir);
      setDone(r.message || "Moved. Sign in again.");
      setTimeout(() => window.location.reload(), 2500);
    } catch (e) { setErr(e.message); setLocal(""); setDir(""); }
    finally { setBusy(false); }
  };
  const input = { background: T.bg, border: `1px solid ${T.border}`, borderRadius: 6, color: T.text, padding: "8px 10px", fontSize: 14, outline: "none", width: "100%", boxSizing: "border-box", marginTop: 4 };
  return (
    <div data-testid="directory-move" style={{ marginTop: 16, paddingTop: 14, borderTop: `1px solid ${T.border}` }}>
      <div style={{ fontWeight: 600, color: T.textBright, fontSize: 14 }}>Move to your directory account</div>
      <div style={{ fontSize: 13, color: T.textDim, lineHeight: 1.5, marginTop: 4 }}>
        The directory has an account with your name. You can move this account to it: your networks, history and settings stay, and from then on you sign in with your directory password. KoreChat stops keeping a password for you.
      </div>
      <ul style={{ fontSize: 12, color: T.textFaint, lineHeight: 1.6, margin: "6px 0 0", paddingLeft: 18 }}>
        <li>You are signed out everywhere and sign in again with your directory password.</li>
        {offer.passkeys > 0 && <li>Your {offer.passkeys === 1 ? "passkey is" : `${offer.passkeys} passkeys are`} removed: directory accounts cannot use passkeys.</li>}
        {offer.role_changes && <li>Your role becomes {offer.role_after}, as the directory says.</li>}
        {offer.last_local_admin && <li style={{ color: T.amber }}>This is the last local administrator account. If the directory is down you will not be able to sign in. Consider keeping a local admin.</li>}
        <li>This cannot be undone from here.</li>
      </ul>
      <label style={{ display: "block", marginTop: 10, fontSize: 12, color: T.textFaint }}>Your current KoreChat password
        <input aria-label="Current KoreChat password" type="password" autoComplete="current-password" value={local} onChange={e => setLocal(e.target.value)} style={input} />
      </label>
      <label style={{ display: "block", marginTop: 8, fontSize: 12, color: T.textFaint }}>Your directory password
        <input aria-label="Directory password" type="password" autoComplete="off" value={dir} onChange={e => setDir(e.target.value)} style={input} />
      </label>
      {err && <div role="alert" style={{ color: T.red, fontSize: 13, marginTop: 8 }}>{err}</div>}
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        <button onClick={go} disabled={busy || !local || !dir}
          style={{ ...MONO, padding: "9px 14px", borderRadius: 5, fontSize: 14, fontWeight: 700, cursor: (busy || !local || !dir) ? "default" : "pointer",
            background: (busy || !local || !dir) ? T.bg : T.accentBg2, border: `1px solid ${(busy || !local || !dir) ? T.border : T.accent}`, color: (busy || !local || !dir) ? T.textFaint : T.accent }}>
          {busy ? "Moving…" : "Move my account"}
        </button>
        {onClose && <button onClick={onClose} disabled={busy} style={{ ...MONO, background: "none", border: "none", color: T.textFaint, padding: "9px 8px", fontSize: 14, cursor: "pointer" }}>Not now</button>}
      </div>
    </div>
  );
}

// A bar after signing in with a local account that the directory also knows.
// "Not now" is remembered for this person on this browser; Settings still has it.
export function MoveBanner({ T, MONO, me }) {
  const [offer, setOffer] = useState(null);
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(false);
  const id = me && me.id;
  const local = !!me && me.auth_source !== "ldap";
  useEffect(() => {
    if (!local) return;
    let gone = false;
    MoveAPI.offer().then(o => { if (!gone) setOffer(o); }).catch(() => {});
    return () => { gone = true; };
  }, [local, id]);
  if (!local || !offer || !offer.available || hidden) return null;
  try { if (localStorage.getItem(dismissKey(id))) return null; } catch { /* no storage */ }
  const dismiss = () => { try { localStorage.setItem(dismissKey(id), "1"); } catch { /* no storage */ } setHidden(true); };
  return (
    <>
      <div role="status" data-testid="move-banner" style={{
        position: "fixed", left: "50%", transform: "translateX(-50%)", top: "calc(12px + env(safe-area-inset-top, 0px))", zIndex: 8000,
        display: "flex", alignItems: "center", gap: 10, maxWidth: "calc(100vw - 24px)", padding: "8px 12px", borderRadius: 8,
        background: T.bgPanel || T.bg, border: `1px solid ${T.accent}`, color: T.textBright, boxShadow: "0 4px 16px #0006", fontSize: 14, flexWrap: "wrap",
      }}>
        <span>Your account also exists in the directory.</span>
        <button onClick={() => setOpen(true)} style={{ padding: "6px 12px", borderRadius: 5, fontSize: 13, fontWeight: 700, cursor: "pointer", minHeight: 36, background: T.accentBg2, border: `1px solid ${T.accent}`, color: T.accent }}>Move it</button>
        <button onClick={dismiss} style={{ padding: "6px 10px", minHeight: 36, background: "none", border: "none", color: T.textFaint, cursor: "pointer", fontSize: 13 }}>Not now</button>
      </div>
      {open && (
        <div role="dialog" aria-label="Move to your directory account" style={{ position: "fixed", inset: 0, zIndex: 8500, background: "#0008", display: "flex", alignItems: "center", justifyContent: "center", padding: 12 }}>
          <div style={{ background: T.bgPanel || T.bg, border: `1px solid ${T.border}`, borderRadius: 10, padding: 18, width: 440, maxWidth: "100%", maxHeight: "90dvh", overflowY: "auto" }}>
            <DirectoryMove T={T} MONO={MONO} onClose={() => setOpen(false)} />
          </div>
        </div>
      )}
    </>
  );
}
