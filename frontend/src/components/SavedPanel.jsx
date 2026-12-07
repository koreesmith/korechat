import { useTheme } from "../theme.jsx";
import { MONO, fmtTime, nickColor, renderText } from "../helpers.jsx";
import { clearReminder, unsave, useSaved, whenText } from "../saved.js";

// Messages kept for later, with their reminders. Opens beside the chat.
export function SavedPanel({ myNick, networks, onClose, onOpen }) {
  const T = useTheme();
  const items = useSaved();
  return (
    <div role="complementary" aria-label="Saved items"
      style={{position:"absolute",top:0,right:0,bottom:0,width:"min(400px,100%)",zIndex:30,background:T.bgPanel,
        borderLeft:`1px solid ${T.border}`,display:"flex",flexDirection:"column",boxShadow:"-4px 0 16px #0004"}}>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",padding:"10px 14px",borderBottom:`1px solid ${T.border}`}}>
        <span style={{...MONO,fontWeight:700,color:T.textBright}}>Saved</span>
        <button onClick={onClose} aria-label="Close saved" style={{background:"none",border:"none",color:T.textDim,fontSize:18,cursor:"pointer"}}>✕</button>
      </div>
      <div className="kc-vscroll" style={{overflowY:"auto",flex:1}}>
        {items.length===0&&(
          <div style={{padding:16,color:T.textFaint,fontSize:14,lineHeight:1.5}}>
            Nothing saved yet. Use the bookmark or clock on a message to keep it or be reminded.
          </div>
        )}
        {items.map(it=>{
          const pending=it.remind_at&&!it.reminded_at;
          return (
            <div key={it.id} data-testid="saved-item" style={{padding:"10px 14px",borderBottom:`1px solid ${T.borderFaint}`}}>
              <div style={{display:"flex",gap:8,alignItems:"baseline"}}>
                <span style={{fontWeight:700,fontSize:14,color:nickColor(it.nick||"?")}}>{it.nick}</span>
                <span style={{fontSize:12,color:T.textFaint}}>{it.target}{networks[it.network_id]?` · ${networks[it.network_id].name}`:""}</span>
                {it.msg_time&&<span style={{fontSize:12,color:T.textDim,marginLeft:"auto"}}>{fmtTime(it.msg_time)}</span>}
              </div>
              <div style={{fontSize:14,color:T.text,lineHeight:1.5,wordBreak:"break-word",margin:"3px 0"}}>{renderText(it.text,myNick,T)}</div>
              {it.remind_at&&(
                <div style={{fontSize:12,color:pending?T.accent:T.textFaint}}>
                  {pending?`⏰ Reminder ${whenText(it.remind_at)}`:"⏰ Reminded"}
                </div>
              )}
              <div style={{display:"flex",gap:12,marginTop:4}}>
                <button onClick={()=>onOpen(it)} style={{background:"none",border:"none",color:T.accent,cursor:"pointer",fontSize:13,padding:0}}>Show in chat</button>
                {pending&&<button onClick={()=>clearReminder(it)} style={{background:"none",border:"none",color:T.textDim,cursor:"pointer",fontSize:13,padding:0}}>Cancel reminder</button>}
                <button onClick={()=>unsave(it)} style={{background:"none",border:"none",color:T.textDim,cursor:"pointer",fontSize:13,padding:0,marginLeft:"auto"}}>Remove</button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
