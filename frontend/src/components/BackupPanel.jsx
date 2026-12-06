import { useRef, useState } from "react";
import { BackupAPI } from "../api.js";
import { describeReport, fileNameFrom, MIN_PASSPHRASE } from "../backupReport.js";

// Make and restore a backup. scope "user" is a person's own data; "instance"
// (administrators) is every account. Restoring shows a preview first, and only
// the "Restore" button after a preview changes anything.
export function BackupPanel({ scope, T, MONO }) {
  const admin = scope === "instance";
  const fileRef = useRef(null);
  const [history, setHistory] = useState(true);
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState(null); // {ok, text}

  const [file, setFile] = useState(null);
  const [rPass, setRPass] = useState("");
  const [rHistory, setRHistory] = useState(true);
  const [rSettings, setRSettings] = useState(false);
  const [existing, setExisting] = useState("skip");
  const [preview, setPreview] = useState(null); // the report of the last preview
  const [done, setDone] = useState(null);       // the report of the last real restore
  const [rErr, setRErr] = useState("");

  const box = { background: T.bg, border: `1px solid ${T.border}`, borderRadius: 8, padding: "14px 16px" };
  const label = { ...MONO, fontSize: 13, color: T.textDim, display: "flex", gap: 8, alignItems: "center", cursor: "pointer" };
  const input = { ...MONO, width: "100%", boxSizing: "border-box", padding: "8px 10px", borderRadius: 5, fontSize: 14,
    background: T.bgPanel, border: `1px solid ${T.border}`, color: T.textBright };
  const btn = (on, primary) => ({ ...MONO, padding: "8px 14px", borderRadius: 5, fontSize: 14, fontWeight: 700,
    cursor: on ? "pointer" : "default", opacity: on ? 1 : 0.5, background: primary ? T.accentBg2 : "transparent",
    border: `1px solid ${primary ? T.accent : T.border}`, color: primary ? T.accent : T.textDim });

  const passOk = admin ? pass.length >= MIN_PASSPHRASE : pass === "" || pass.length >= MIN_PASSPHRASE;
  const passHint = pass !== "" && pass.length < MIN_PASSPHRASE ? `At least ${MIN_PASSPHRASE} characters.` : "";

  const makeBackup = async () => {
    setBusy("export"); setMsg(null);
    try {
      const { blob, disposition, note } = await BackupAPI.download(admin, { history, passphrase: pass });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = fileNameFrom(disposition, "korechat-backup.korechat-backup.gz");
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      setMsg({ ok: true, text: "Backup downloaded." + (note ? " Note: " + note + "." : "") });
    } catch (e) { setMsg({ ok: false, text: String(e.message || e) }); }
    setBusy("");
  };

  const fields = (dry) => ({ passphrase: rPass, history: rHistory, apply_settings: rSettings, dry_run: dry, ...(admin ? { existing_users: existing } : {}) });
  const run = async (dry) => {
    setBusy(dry ? "preview" : "restore"); setRErr("");
    if (!dry) setDone(null);
    try {
      const rep = await BackupAPI.restore(admin, fields(dry), file);
      if (dry) { setPreview(rep); setDone(null); } else { setDone(rep); setPreview(null); }
    } catch (e) { setRErr(String(e.message || e)); if (dry) setPreview(null); }
    setBusy("");
  };
  const changed = () => { setPreview(null); setDone(null); setRErr(""); };

  const report = (rep, title, testid) => (
    <div data-testid={testid} style={{ ...box, marginTop: 10 }}>
      <div style={{ ...MONO, fontSize: 13, fontWeight: 700, color: T.textBright, marginBottom: 6 }}>{title}</div>
      <div style={{ ...MONO, fontSize: 12, color: T.textFaint, marginBottom: 6 }}>
        Backup made {rep.created_at ? new Date(rep.created_at).toLocaleString() : "(date unknown)"}
        {rep.file_has_history ? ", with message history" : ", without message history"}
      </div>
      <ul style={{ margin: 0, paddingLeft: 18, ...MONO, fontSize: 13, color: T.textDim, lineHeight: 1.7 }}>
        {describeReport(rep).map((l, i) => <li key={i}>{l}</li>)}
      </ul>
      {(rep.warnings || []).length > 0 && (
        <ul style={{ margin: "8px 0 0", paddingLeft: 18, ...MONO, fontSize: 13, color: T.red || "#f85149", lineHeight: 1.6 }}>
          {rep.warnings.map((w, i) => <li key={i}>{w}</li>)}
        </ul>
      )}
    </div>
  );

  return (
    <div data-testid={`backup-${scope}`} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={box}>
        <div style={{ ...MONO, fontSize: 14, fontWeight: 700, color: T.textBright, marginBottom: 4 }}>
          {admin ? "Back up the whole server" : "Back up my data and settings"}
        </div>
        <div style={{ fontSize: 13, color: T.textFaint, lineHeight: 1.5, marginBottom: 10 }}>
          {admin
            ? "Every account, its networks, saved messages and settings, and the directory sign-in settings. The file holds password hashes and network passwords, so a passphrase is required: they are locked with it and nothing else can open them."
            : "Your networks, settings, saved messages and (if you choose) your whole message history. Add a passphrase to include your saved server passwords; they are locked with it. Without one they are left out."}
        </div>
        <label style={{ ...label, marginBottom: 8 }}>
          <input type="checkbox" checked={history} onChange={e => setHistory(e.target.checked)} /> Include message history (can make the file large)
        </label>
        <label style={{ ...MONO, fontSize: 12, color: T.textFaint, display: "block", marginBottom: 4 }} htmlFor={`bk-pass-${scope}`}>
          {admin ? "Passphrase (required)" : "Passphrase (optional)"}
        </label>
        <input id={`bk-pass-${scope}`} type="password" autoComplete="new-password" value={pass} onChange={e => setPass(e.target.value)} style={input} />
        {passHint && <div style={{ ...MONO, fontSize: 12, color: T.red || "#f85149", marginTop: 4 }}>{passHint}</div>}
        <div style={{ ...MONO, fontSize: 12, color: T.textFaint, marginTop: 6 }}>Keep the passphrase safe. It cannot be recovered, and without it the passwords in the file cannot be read.</div>
        <div style={{ marginTop: 10 }}>
          <button onClick={makeBackup} disabled={!passOk || busy !== ""} style={btn(passOk && busy === "", true)}>
            {busy === "export" ? "Making the backup…" : "⬇ Download backup"}
          </button>
        </div>
        {msg && <div role="status" style={{ ...MONO, fontSize: 13, marginTop: 8, color: msg.ok ? T.green || T.accent : T.red || "#f85149" }}>{msg.text}</div>}
      </div>

      <div style={box}>
        <div style={{ ...MONO, fontSize: 14, fontWeight: 700, color: T.textBright, marginBottom: 4 }}>
          {admin ? "Restore a server backup" : "Restore from a backup"}
        </div>
        <div style={{ fontSize: 13, color: T.textFaint, lineHeight: 1.5, marginBottom: 10 }}>
          {admin
            ? "Adds what is in the file. Nothing is deleted and existing accounts are left alone unless you choose to add to them."
            : "Adds what is in the file to your account. Nothing is deleted. Networks you already have are matched by name and address, not duplicated."}
          {" "}You always see a preview first.
        </div>
        <input ref={fileRef} type="file" accept=".gz,application/gzip" data-testid={`backup-file-${scope}`}
          onChange={e => { setFile(e.target.files?.[0] || null); changed(); }} style={{ ...MONO, fontSize: 13, color: T.textDim, marginBottom: 10 }} />
        <label style={{ ...MONO, fontSize: 12, color: T.textFaint, display: "block", marginBottom: 4 }} htmlFor={`bk-rpass-${scope}`}>Passphrase (if the file has one)</label>
        <input id={`bk-rpass-${scope}`} type="password" autoComplete="off" value={rPass} onChange={e => { setRPass(e.target.value); changed(); }} style={input} />
        <label style={{ ...label, marginTop: 10 }}>
          <input type="checkbox" checked={rHistory} onChange={e => { setRHistory(e.target.checked); changed(); }} /> Restore message history
        </label>
        <label style={{ ...label, marginTop: 6 }}>
          <input type="checkbox" checked={rSettings} onChange={e => { setRSettings(e.target.checked); changed(); }} />
          {admin ? "Replace settings with the ones in the file (including directory sign-in)" : "Replace my settings (theme, sidebar, networks' options) with the ones in the file"}
        </label>
        {admin && (
          <label style={{ ...label, marginTop: 6 }}>
            If an account already exists:
            <select value={existing} onChange={e => { setExisting(e.target.value); changed(); }}
              style={{ ...MONO, fontSize: 13, background: T.bgPanel, color: T.textBright, border: `1px solid ${T.border}`, borderRadius: 4, padding: "3px 6px" }}>
              <option value="skip">leave it alone</option>
              <option value="merge">add the file's data to it</option>
            </select>
          </label>
        )}
        <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
          <button onClick={() => run(true)} disabled={!file || busy !== ""} style={btn(!!file && busy === "", false)}>
            {busy === "preview" ? "Reading the file…" : "Preview"}
          </button>
          <button onClick={() => run(false)} disabled={!preview || busy !== ""} style={btn(!!preview && busy === "", true)}>
            {busy === "restore" ? "Restoring…" : "Restore"}
          </button>
        </div>
        {rErr && <div role="alert" style={{ ...MONO, fontSize: 13, marginTop: 8, color: T.red || "#f85149" }}>{rErr}</div>}
        {preview && report(preview, "This is what restoring would do. Nothing has been changed yet.", "backup-preview")}
        {done && report(done, "Restored.", "backup-done")}
      </div>
    </div>
  );
}
