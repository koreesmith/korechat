import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTheme } from "../theme.jsx";
import { useReactions, mine } from "../reactions.js";
import { loadEmoji } from "../emoji.js";
import { EmojiPicker } from "./EmojiPicker.jsx";
import { pickerPlace } from "../emojiPlace.js";

const QUICK = ["👍", "❤️", "😂", "🎉", "😮", "😢"];

// Emoji under a message with how many people used each. Click to add yours or
// take it back.
export function ReactionChips({ netId, msgid, myNick, onToggle }) {
  const T = useTheme();
  const list = useReactions(netId, msgid);
  if (!list.length) return null;
  return (
    <div role="group" aria-label="Reactions" style={{display:"flex",flexWrap:"wrap",gap:6,marginTop:4}}>
      {list.map(r => {
        const own = mine(list, r.emoji, myNick);
        return (
          <button key={r.emoji} onClick={() => onToggle?.(r.emoji)} disabled={!onToggle}
            title={`${r.nicks.join(", ")} reacted with ${r.emoji}`} aria-pressed={own}
            style={{display:"inline-flex",alignItems:"center",gap:5,padding:"1px 8px",borderRadius:12,fontSize:13,cursor:onToggle?"pointer":"default",
              background:own?T.accentBg:T.bgPanel,color:own?T.accent:T.textDim,
              border:`1px solid ${own?T.accent:T.border}`}}>
            <span style={{fontSize:15}}>{r.emoji}</span><span>{r.nicks.length}</span>
          </button>
        );
      })}
    </div>
  );
}

// The small bar that appears over a message under the pointer.
export function ActionBar({ onReact, children }) {
  const T = useTheme();
  const [more, setMore] = useState(false);
  const [index, setIndex] = useState(null);
  const [place, setPlace] = useState(null);
  const toggle = useRef(null);
  // The panel is placed once, so close it if the page moves underneath.
  useEffect(() => {
    if (!more) return;
    const close = () => setMore(false);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => { window.removeEventListener("resize", close); window.removeEventListener("scroll", close, true); };
  }, [more]);
  const btn = {background:"transparent",border:"none",cursor:"pointer",fontSize:16,lineHeight:1,padding:"4px 6px",borderRadius:4,color:T.textDim};
  return (
    <div style={{position:"absolute",right:16,top:-14,zIndex:15}}>
      <div role="toolbar" aria-label="Message actions" className="kc-actionbar"
        style={{display:"flex",flexWrap:"wrap",justifyContent:"flex-end",alignItems:"center",gap:2,maxWidth:"calc(100vw - 32px)",background:T.bgPanel,border:`1px solid ${T.border}`,borderRadius:8,padding:"2px 4px",boxShadow:"0 2px 8px #0005"}}>
        {onReact && QUICK.map(e => (
          <button key={e} title={`React with ${e}`} aria-label={`React with ${e}`} onClick={() => onReact(e)} style={btn}>{e}</button>
        ))}
        {onReact && (
          <button ref={toggle} title="More reactions" aria-label="More reactions" data-emoji-toggle
            onClick={() => {
              if (!index) loadEmoji().then(setIndex).catch(() => {});
              if (!more && toggle.current) setPlace(pickerPlace(toggle.current.getBoundingClientRect(), window.innerWidth, window.innerHeight));
              setMore(m => !m);
            }} style={btn}>＋</button>
        )}
        {children}
      </div>
      {more && place && createPortal(
        <div style={{position:"fixed",top:place.top,left:place.left,width:place.width,zIndex:700}}>
          <EmojiPicker index={index} onClose={() => setMore(false)} onPick={c => { onReact(c); setMore(false); }}/>
        </div>,
        document.body
      )}
    </div>
  );
}
