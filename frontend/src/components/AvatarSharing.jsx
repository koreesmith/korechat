import { useEffect, useState } from "react";
import { AvatarShareAPI } from "../api.js";

// A row in "Profile pictures": publish my picture to the IRC networks I use.
export function AvatarSharing({ T, MONO }) {
  const [st, setSt] = useState(null); // { available, share }
  const [err, setErr] = useState("");
  useEffect(() => { AvatarShareAPI.get().then(setSt).catch(e => setErr(String(e.message || e))); }, []);
  const flip = async () => {
    setErr("");
    try { setSt(await AvatarShareAPI.set(!st.share)); } catch (e) { setErr(String(e.message || e)); }
  };
  if (!st && !err) return null;
  return (
    <div data-testid="avatar-sharing" style={{ background: T.bg, borderRadius: 8, border: `1px solid ${T.border}`, padding: "16px 18px" }}>
      <div style={{ ...MONO, fontSize: 14, fontWeight: 700, color: T.textBright, marginBottom: 4 }}>Your picture on IRC networks</div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
        <div>
          <div style={{ fontSize: 14, color: T.text, fontWeight: 500 }}>Share my picture</div>
          <div style={{ fontSize: 12, color: T.textFaint, marginTop: 2, lineHeight: 1.5 }}>
            {st && !st.available
              ? "Not set up on this server: the administrator needs to set PUBLIC_URL for pictures to be published."
              : "On servers that support it, the picture you uploaded here is published so people on other IRC clients see it next to your nick. Anyone on the network can then open that picture. Turn this off to take it down."}
          </div>
        </div>
        {st && (
          <button onClick={flip} disabled={!st.available} aria-pressed={!!st.share}
            style={{ ...MONO, flexShrink: 0, padding: "4px 14px", borderRadius: 20, border: "none", cursor: st.available ? "pointer" : "default", opacity: st.available ? 1 : 0.5,
              fontSize: 12, fontWeight: 700, background: st.share ? T.green : T.border, color: st.share ? "#fff" : T.textFaint }}>
            {st.share ? "ON" : "OFF"}
          </button>
        )}
      </div>
      {err && <div role="alert" style={{ ...MONO, fontSize: 12, color: T.red || "#f85149", marginTop: 6 }}>{err}</div>}
    </div>
  );
}
