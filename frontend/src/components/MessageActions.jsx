import { useState } from "react";
import { useTheme } from "../theme.jsx";
import { useReactions, mine } from "../reactions.js";
import { loadEmoji } from "../emoji.js";
import { EmojiPicker } from "./EmojiPicker.jsx";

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
  const btn = {background:"transparent",border:"none",cursor:"pointer",fontSize:16,lineHeight:1,padding:"4px 6px",borderRadius:4,color:T.textDim};
  return (
    <div style={{position:"absolute",right:16,top:-14,zIndex:15}}>
      <div role="toolbar" aria-label="Message actions"
        style={{display:"flex",alignItems:"center",gap:2,background:T.bgPanel,border:`1px solid ${T.border}`,borderRadius:8,padding:"2px 4px",boxShadow:"0 2px 8px #0005"}}>
        {onReact && QUICK.map(e => (
          <button key={e} title={`React with ${e}`} aria-label={`React with ${e}`} onClick={() => onReact(e)} style={btn}>{e}</button>
        ))}
        {onReact && (
          <button title="More reactions" aria-label="More reactions" data-emoji-toggle
            onClick={() => { if (!index) loadEmoji().then(setIndex).catch(() => {}); setMore(m => !m); }} style={btn}>＋</button>
        )}
        {children}
      </div>
      {more && (
        <div style={{position:"absolute",right:0,top:"100%",marginTop:4}}>
          <EmojiPicker index={index} onClose={() => setMore(false)} onPick={c => { onReact(c); setMore(false); }}/>
        </div>
      )}
    </div>
  );
}
