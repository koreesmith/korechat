import { useCallback, useEffect, useState } from "react";
import { disablePush, enablePush, pushStatus, syncPush, testPush } from "../push.js";

// Push notifications for this device: they arrive even when KoreChat is closed.
// The same pause, quiet hours and mute settings as the rest of this page apply.
export function PushSettings({ T, MONO, notifPrefs, muted }) {
  const [st, setSt] = useState(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState(null); // {ok, text}
  const [withText, setWithText] = useState(() => localStorage.getItem("kc_push_text") === "1");

  const refresh = useCallback(() => pushStatus().then(setSt).catch(e => setSt({ supported: false, reason: String(e.message || e) })), []);
  useEffect(() => { refresh(); }, [refresh]);

  const run = async (what, fn, okText) => {
    setBusy(what); setMsg(null);
    try { await fn(); if (okText) setMsg({ ok: true, text: okText }); }
    catch (e) { setMsg({ ok: false, text: String(e.message || e) }); }
    await refresh();
    setBusy("");
  };

  const toggleText = v => {
    setWithText(v);
    localStorage.setItem("kc_push_text", v ? "1" : "0");
    if (st?.subscribed) syncPush(notifPrefs, muted, v);
  };

  const card = { background: T.bg, borderRadius: 8, border: `1px solid ${T.border}`, padding: "16px 18px" };
  const btn = on => ({ ...MONO, padding: "7px 14px", borderRadius: 5, fontSize: 13, fontWeight: 700, cursor: on ? "pointer" : "default",
    opacity: on ? 1 : 0.5, background: "transparent", border: `1px solid ${T.border}`, color: T.textDim });
  const primary = on => ({ ...btn(on), background: T.accentBg2, border: `1px solid ${T.accent}`, color: T.accent });

  return (
    <div data-testid="push-settings" style={card}>
      <div style={{ ...MONO, fontSize: 14, fontWeight: 700, color: T.textBright, marginBottom: 4 }}>Push notifications on this device</div>
      {!st && <div style={{ fontSize: 13, color: T.textFaint }}>Checking…</div>}
      {st && !st.supported && <div style={{ fontSize: 13, color: T.textFaint, lineHeight: 1.5 }}>{st.reason}</div>}
      {st && st.supported && (
        <>
          <div style={{ fontSize: 13, color: T.textFaint, lineHeight: 1.5, marginBottom: 10 }}>
            Get a notification for mentions, direct messages and reminders when KoreChat is closed. Your pauses, quiet hours and muted windows
            apply. Each device is turned on separately.
          </div>
          {st.permission === "denied" && !st.subscribed && (
            <div style={{ ...MONO, fontSize: 13, color: T.red || "#f85149", marginBottom: 8 }}>
              Notifications are blocked for this site. Allow them in the browser's site settings, then come back.
            </div>
          )}
          <label style={{ ...MONO, fontSize: 13, color: T.textDim, display: "flex", gap: 8, alignItems: "center", marginBottom: 6 }}>
            <input type="checkbox" checked={withText} onChange={e => toggleText(e.target.checked)} />
            Show the message text in the notification
          </label>
          <div style={{ ...MONO, fontSize: 12, color: T.textFaint, marginBottom: 12 }}>
            Off by default: the notification then only says who wrote and where, so nothing private shows on a lock screen.
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {!st.subscribed ? (
              <button onClick={() => run("on", () => enablePush(notifPrefs, muted, withText), "Push notifications are on for this device.")}
                disabled={busy !== "" || st.permission === "denied"} style={primary(busy === "" && st.permission !== "denied")}>
                {busy === "on" ? "Turning on…" : "Turn on"}
              </button>
            ) : (
              <>
                <button onClick={async () => {
                  setBusy("test"); setMsg(null);
                  const r = await testPush().catch(e => ({ ok: false, error: String(e.message || e) }));
                  setMsg(r.ok ? { ok: true, text: "Sent. A notification should appear in a moment." } : { ok: false, text: r.error || "The test failed." });
                  if (r.gone) await disablePush();
                  await refresh(); setBusy("");
                }} disabled={busy !== ""} style={primary(busy === "")}>{busy === "test" ? "Sending…" : "Send a test"}</button>
                <button onClick={() => run("off", disablePush, "Push notifications are off for this device.")} disabled={busy !== ""} style={btn(busy === "")}>
                  {busy === "off" ? "Turning off…" : "Turn off"}
                </button>
              </>
            )}
          </div>
          <div style={{ ...MONO, fontSize: 12, color: T.textFaint, marginTop: 10 }}>
            Status: {st.subscribed ? "on" : "off"} for this device.
          </div>
        </>
      )}
      {msg && <div role="status" style={{ ...MONO, fontSize: 13, marginTop: 8, color: msg.ok ? T.green || T.accent : T.red || "#f85149" }}>{msg.text}</div>}
    </div>
  );
}
