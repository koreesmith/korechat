import { useEffect, useState } from "react";
import { currentEnv, installAdvice, onInstallChange, promptInstall } from "../install.js";

// Settings card: install KoreChat as an app on this device.
export function InstallApp({ T, MONO }) {
  const [env, setEnv] = useState(currentEnv);
  const [note, setNote] = useState("");
  useEffect(() => onInstallChange(() => setEnv(currentEnv())), []);
  const a = installAdvice(env);
  return (
    <div data-testid="install-app" style={{ background: T.bg, borderRadius: 8, border: `1px solid ${T.border}`, padding: "16px 18px" }}>
      <div style={{ ...MONO, fontSize: 14, fontWeight: 700, color: T.textBright, marginBottom: 4 }}>Install as an app</div>
      <div style={{ fontSize: 13, color: T.textFaint, lineHeight: 1.5, marginBottom: a.kind === "prompt" ? 10 : 0 }}>{a.text}</div>
      {a.kind === "prompt" && (
        <button onClick={async () => { const r = await promptInstall(); setNote(r === "accepted" ? "Installing…" : ""); setEnv(currentEnv()); }}
          style={{ ...MONO, padding: "7px 14px", borderRadius: 5, fontSize: 13, fontWeight: 700, cursor: "pointer",
            background: T.accentBg2, border: `1px solid ${T.accent}`, color: T.accent }}>Install</button>
      )}
      {note && <div role="status" style={{ ...MONO, fontSize: 13, marginTop: 8, color: T.accent }}>{note}</div>}
    </div>
  );
}
