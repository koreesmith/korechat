import { useEffect, useState } from "react";
import { useTheme } from "../theme.jsx";
import { MONO, fmtTime, nickColor, renderText } from "../helpers.jsx";
import { API_BASE } from "../config.js";

// A message with every reply to it, oldest first, in a panel beside the chat.
export function ThreadPanel({ netId, msgid, myNick, onClose, onJump }) {
  const T = useTheme();
  const [list, setList] = useState(null);
  useEffect(() => {
    let live = true;
    setList(null);
    fetch(`${API_BASE.replace("/networks", "")}/thread?network_id=${encodeURIComponent(netId)}&msgid=${encodeURIComponent(msgid)}`, { credentials: "include" })
      .then(r => (r.ok ? r.json() : []))
      .catch(() => [])
      .then(l => { if (live) setList(l); });
    return () => { live = false; };
  }, [netId, msgid]);
  return (
    <div role="complementary" aria-label="Thread"
      style={{position:"absolute",top:0,right:0,bottom:0,width:"min(380px,100%)",zIndex:30,background:T.bgPanel,
        borderLeft:`1px solid ${T.border}`,display:"flex",flexDirection:"column",boxShadow:"-4px 0 16px #0004"}}>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",padding:"10px 14px",borderBottom:`1px solid ${T.border}`}}>
        <span style={{...MONO,fontWeight:700,color:T.textBright}}>Thread</span>
        <button onClick={onClose} aria-label="Close thread"
          style={{background:"none",border:"none",color:T.textDim,fontSize:18,cursor:"pointer"}}>✕</button>
      </div>
      <div className="kc-vscroll" style={{overflowY:"auto",flex:1,padding:"8px 0"}}>
        {list === null && <div style={{padding:16,color:T.textFaint,fontSize:14}}>Loading…</div>}
        {list && list.length === 0 && <div style={{padding:16,color:T.textFaint,fontSize:14}}>This message is not in the saved history.</div>}
        {list && list.map((e, i) => (
          <div key={e.id} style={{padding:"6px 14px",borderLeft:i===0?`3px solid ${T.accent}`:"3px solid transparent"}}>
            <div style={{display:"flex",gap:8,alignItems:"baseline"}}>
              <span style={{fontWeight:700,fontSize:14,color:nickColor(e.nick)}}>{e.nick}</span>
              <span style={{fontSize:12,color:T.textDim}}>{fmtTime(e.timestamp)}</span>
              {e.msgid && <button onClick={() => onJump(e.msgid)} title="Show in the chat"
                style={{marginLeft:"auto",background:"none",border:"none",color:T.textFaint,fontSize:12,cursor:"pointer"}}>show</button>}
            </div>
            <div style={{fontSize:14,color:T.text,lineHeight:1.5,wordBreak:"break-word"}}>{renderText(e.text, myNick, T)}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
