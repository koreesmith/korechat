import { useRef, useState } from "react";
import { useTheme } from "../theme.jsx";
import { Avatar } from "./Avatar.jsx";

// ─── CtxItem: reusable context menu row ─────────────────────────────────────
export function CtxItem({ icon, label, onClick, color, danger }) {
  const T = useTheme();
  const [hov, setHov] = useState(false);
  return (
    <div onClick={onClick}
      onMouseEnter={()=>setHov(true)} onMouseLeave={()=>setHov(false)}
      style={{display:"flex",alignItems:"center",gap:8,padding:"6px 12px",
        fontSize:14,cursor:"pointer",borderRadius:4,margin:"1px 4px",
        background:hov?T.border:"transparent",
        color:color||(danger?T.red:T.text),
        fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",
        userSelect:"none",WebkitUserSelect:"none"}}>
      <span style={{width:16,textAlign:"center",fontSize:14,flexShrink:0}}>{icon}</span>
      <span>{label}</span>
    </div>
  );
}

// ─── Sidebar row (channel or direct message) ────────────────────────────────
// One row style for both kinds so names line up in a single column.
//   kind:     "channel" | "dm"
//   unread:   unread line count; mentions: how many of them name the user
//   Channels show a number badge only for mentions and are otherwise bold when
//   unread. DMs always show their unread count. Muted rows never badge.
export function SidebarItem({ netId, chanName, kind, active, unread, mentions=0, onClick, onContextMenu, left, muted,
    online, compact, mobile, showDragHandle, isDragging, isDragTarget, onDragStart, onDragEnd, onDragOver, onDrop }) {
  const T=useTheme();
  const [hov, setHov] = useState(false);
  const longPressTimer = useRef(null);
  const touchPos = useRef(null);
  const didLongPress = useRef(false);

  const handleTouchStart = (e) => {
    didLongPress.current = false;
    const t = e.touches[0];
    touchPos.current = {x: t.clientX, y: t.clientY};
    longPressTimer.current = setTimeout(() => {
      didLongPress.current = true;
      onContextMenu && onContextMenu({preventDefault:()=>{}, clientX:touchPos.current.x, clientY:touchPos.current.y});
    }, 500);
  };
  const handleTouchMove = (e) => {
    if (!touchPos.current) return;
    const t = e.touches[0];
    if (Math.hypot(t.clientX - touchPos.current.x, t.clientY - touchPos.current.y) > 10)
      clearTimeout(longPressTimer.current);
  };
  const handleTouchEnd = () => clearTimeout(longPressTimer.current);
  const handleClick = (e) => { if (!didLongPress.current) onClick && onClick(e); };

  const isDm = kind==="dm";
  const label = isDm ? chanName : chanName.replace(/^#/,"");
  const hasUnread = unread>0 && !active && !muted;
  const badge = !active && !muted ? (isDm ? unread : mentions) : 0;

  const icon = isDm ? (
    <span style={{position:"relative",display:"inline-flex",flexShrink:0,width:18,justifyContent:"center"}}>
      <Avatar nick={chanName} size={18} netId={netId}/>
      {online!==undefined&&(
        <span style={{position:"absolute",bottom:-1,right:-1,width:7,height:7,borderRadius:"50%",
          background:online?T.green:T.textGhost,border:`1.5px solid ${active?T.accent:T.bgSide}`}}/>
      )}
    </span>
  ) : (
    <span style={{width:18,textAlign:"center",flexShrink:0,fontSize:15,opacity:active?0.8:0.55,
      fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>#</span>
  );

  const color = active ? T.bg
    : left ? T.textFaint
    : hasUnread ? T.textBright
    : T.textDim;

  return (
    <div className="kc-sb-hp" onClick={handleClick}
      onContextMenu={onContextMenu}
      onMouseEnter={()=>setHov(true)} onMouseLeave={()=>setHov(false)}
      onTouchStart={handleTouchStart} onTouchMove={handleTouchMove} onTouchEnd={handleTouchEnd}
      draggable={showDragHandle||undefined}
      onDragStart={showDragHandle?onDragStart:undefined}
      onDragEnd={showDragHandle?onDragEnd:undefined}
      onDragOver={showDragHandle?onDragOver:undefined}
      onDrop={showDragHandle?onDrop:undefined}
      style={{display:"flex",alignItems:"center",gap:8,
        padding:compact?"3px 10px":mobile?"9px 12px":"5px 10px",margin:"1px 8px",borderRadius:6,
        cursor:"pointer",background:active?T.accent:hov?T.border:"transparent",color,
        fontWeight:active||hasUnread?600:400,fontSize:compact?13:15,
        opacity:isDragging?0.45:left?0.6:muted?0.5:1,
        outline:isDragTarget?`2px solid ${T.accent}`:"none",transition:"opacity 0.1s",
        userSelect:"none",WebkitUserSelect:"none"}}>
      {showDragHandle&&(
        <span className="kc-sb-hv" style={{fontSize:10,cursor:"grab",flexShrink:0,userSelect:"none",
          lineHeight:1,letterSpacing:"-1px",marginLeft:-4,marginRight:-4}}>⠿</span>
      )}
      {icon}
      <span style={{flex:1,minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",
        fontStyle:left?"italic":"normal"}}>{label}</span>
      {badge>0&&(
        <span style={{background:T.accent,color:T.bg,fontSize:11,fontWeight:800,
          borderRadius:10,padding:"1px 6px",minWidth:18,textAlign:"center",
          fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",flexShrink:0,lineHeight:"14px"}}>{badge>99?"99+":badge}</span>
      )}
    </div>
  );
}
