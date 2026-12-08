import { useState } from "react";
import { useTheme } from "../theme.jsx";
import { MONO } from "../helpers.jsx";
import {
  effectiveText, levelSource, setNetLevel, setWindowKeywords, setWindowLevel, setWindowQuiet,
} from "../notifyRules.js";

// The Notifications screen for one channel, one conversation or a whole
// network. target is { netId, name, isDM, netName } for a window, or
// { netId, netName, network: true } for a network.
export function NotifyDialog({ target, notifPrefs, saveNotifPrefs, isMuted, onClose }) {
  const T = useTheme();
  const [word, setWord] = useState("");
  if (!target) return null;
  const isNet = !!target.network;
  const key = `${target.netId}::${target.name}`;
  const muted = !isNet && isMuted ? isMuted(target.netId, target.name) : false;
  const src = isNet ? null : levelSource(notifPrefs, key, target.isDM, muted);
  const own = isNet ? notifPrefs?.netLevels?.[target.netId] || "" : notifPrefs?.levels?.[key] || "";
  const words = notifPrefs?.windowKeywords?.[key] || [];
  const wq = notifPrefs?.windowQuiet?.[key] || { enabled: false, start: "22:00", end: "07:00", allowDMs: false };
  const set = level => saveNotifPrefs(isNet ? setNetLevel(notifPrefs, target.netId, level) : setWindowLevel(notifPrefs, key, level));

  const choices = [
    ["", isNet ? "Default (direct messages: every message, channels: mentions)" : "Follow the network"],
    ["all", "Everything"],
    ["mentions", "Mentions and keywords only"],
    ["none", "Nothing (muted)"],
  ];
  const chip = { ...MONO, padding: "3px 10px", borderRadius: 14, fontSize: 12, background: T.border, color: T.textDim, display: "inline-flex", alignItems: "center", gap: 6 };
  const addWord = () => {
    if (!word.trim()) return;
    saveNotifPrefs(setWindowKeywords(notifPrefs, key, [...words, word]));
    setWord("");
  };
  const input = { background: T.bgInput, border: `1px solid ${T.border}`, color: T.text, borderRadius: 5, padding: "6px 8px", fontSize: 14 };

  return (
    <div role="dialog" aria-modal="true" aria-label="Notifications" style={{ position: "fixed", inset: 0, zIndex: 300, background: "#0008", display: "flex", alignItems: "center", justifyContent: "center", padding: 12 }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} style={{ background: T.bgPanel, border: `1px solid ${T.border}`, borderRadius: 10, width: "100%", maxWidth: 420, maxHeight: "92vh", overflowY: "auto", padding: "18px 20px", color: T.text }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 4 }}>
          <div style={{ ...MONO, fontSize: 15, fontWeight: 700, color: T.textBright }}>Notifications</div>
          <button onClick={onClose} aria-label="Close" style={{ background: "none", border: "none", color: T.textDim, fontSize: 18, cursor: "pointer" }}>✕</button>
        </div>
        <div style={{ ...MONO, fontSize: 12, color: T.textDim, marginBottom: 12 }}>{isNet ? `${target.netName || "Network"} (all its channels and conversations)` : target.name}</div>

        <div role="radiogroup" aria-label="What notifies you" style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: 14 }}>
          {choices.map(([v, label]) => (
            <label key={v || "follow"} style={{ display: "flex", gap: 8, alignItems: "center", padding: "7px 8px", borderRadius: 6, cursor: "pointer", background: own === v ? T.border : "transparent", fontSize: 14 }}>
              <input type="radio" name="notify-level" checked={own === v} onChange={() => set(v)}/>
              {label}
            </label>
          ))}
        </div>

        {!isNet && (
          <div style={{ marginBottom: 14 }}>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Extra keywords for this {target.isDM ? "conversation" : "channel"}</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 6 }}>
              {words.map(w => (
                <span key={w} style={chip}>{w}
                  <button aria-label={`Remove ${w}`} onClick={() => saveNotifPrefs(setWindowKeywords(notifPrefs, key, words.filter(x => x !== w)))}
                    style={{ background: "none", border: "none", color: T.textDim, cursor: "pointer", padding: 0 }}>✕</button>
                </span>
              ))}
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              <input aria-label="Add a keyword" placeholder="Add a word" value={word} maxLength={64} onChange={e => setWord(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") addWord(); }} style={{ ...input, flex: 1, minWidth: 0 }}/>
              <button onClick={addWord} style={{ ...MONO, ...input, cursor: "pointer", fontWeight: 700 }}>Add</button>
            </div>
            <div style={{ fontSize: 12, color: T.textFaint, marginTop: 4 }}>These work together with your keywords for everywhere (in Settings).</div>
          </div>
        )}

        {!isNet && (
          <div style={{ marginBottom: 14, borderTop: `1px solid ${T.borderFaint}`, paddingTop: 12 }}>
            <label style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 14, cursor: "pointer" }}>
              Quiet hours for this {target.isDM ? "conversation" : "channel"}
              <input type="checkbox" checked={!!wq.enabled} onChange={e => saveNotifPrefs(setWindowQuiet(notifPrefs, key, e.target.checked ? { ...wq, enabled: true } : null))}/>
            </label>
            {wq.enabled && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8, fontSize: 13, color: T.textDim }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  From
                  <input type="time" aria-label="Quiet hours start" value={wq.start} onChange={e => saveNotifPrefs(setWindowQuiet(notifPrefs, key, { ...wq, start: e.target.value }))} style={input}/>
                  to
                  <input type="time" aria-label="Quiet hours end" value={wq.end} onChange={e => saveNotifPrefs(setWindowQuiet(notifPrefs, key, { ...wq, end: e.target.value }))} style={input}/>
                </div>
                <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <input type="checkbox" checked={!!wq.allowDMs} onChange={e => saveNotifPrefs(setWindowQuiet(notifPrefs, key, { ...wq, allowDMs: e.target.checked }))}/>
                  Still allow direct messages
                </label>
              </div>
            )}
          </div>
        )}

        <div data-testid="notify-effective" style={{ background: T.bg, border: `1px solid ${T.border}`, borderRadius: 8, padding: "10px 12px", fontSize: 13, lineHeight: 1.5 }}>
          <span style={{ color: T.textFaint }}>Right now: </span>
          {isNet
            ? (own === "all" ? "Every message on this network notifies you, unless a channel says otherwise." : own === "none" ? "Nothing on this network notifies you, unless a channel says otherwise." : own === "mentions" ? "Only mentions and keywords notify you on this network, unless a channel says otherwise." : "Each channel and conversation uses the usual defaults.")
            : effectiveText(notifPrefs, key, target.isDM, muted)}
          {!isNet && src?.from === "muted" && <div style={{ color: T.textFaint, marginTop: 4 }}>This window is muted in the sidebar. Unmute it to use these settings.</div>}
        </div>
        <div style={{ fontSize: 12, color: T.textFaint, marginTop: 10, lineHeight: 1.5 }}>
          Order: this channel, then its network, then your general settings. Pauses and quiet hours apply on top.
        </div>
      </div>
    </div>
  );
}
