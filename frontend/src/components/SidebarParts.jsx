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
        fontFamily:"'Inter var','Inter',sans-serif",
        userSelect:"none",WebkitUserSelect:"none"}}>
      <span style={{width:16,textAlign:"center",fontSize:14,flexShrink:0}}>{icon}</span>
      <span>{label}</span>
    </div>
  );
}

// ─── Sidebar item (channel, DM, or server tab) ───────────────────────────────
// kind: "channel" | "dm" | "server"
export function SidebarItem({ chanName, kind, active, unread, onClick, onContextMenu, left, muted, online, compact,
    showDragHandle, isDragging, isDragTarget, onDragStart, onDragEnd, onDragOver, onDrop }) {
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

  let icon, label;
  if (kind==="server") {
    icon = <span style={{fontSize:12,opacity:0.6,flexShrink:0}}>⚡</span>;
    label = "server";
  } else if (kind==="dm") {
    icon = (
      <span style={{position:"relative",display:"inline-flex",flexShrink:0}}>
        <Avatar nick={chanName} size={16}/>
        {online!==undefined&&(
          <span style={{position:"absolute",bottom:-1,right:-1,width:6,height:6,borderRadius:"50%",
            background:online?"#4af7a0":"#555",border:`1.5px solid ${T.bg}`}}/>
        )}
      </span>
    );
    label = chanName;
  } else {
    // channel — show dimmed lock icon if left
    icon = left
      ? <span style={{fontSize:12,opacity:0.35,flexShrink:0,fontFamily:"'Inter var','Inter',sans-serif"}}>#</span>
      : <span style={{fontSize:13,opacity:0.7,flexShrink:0,fontFamily:"'Inter var','Inter',sans-serif"}}>#</span>;
    label = chanName.replace(/^#/,"");
  }

  const textColor = left
    ? T.textFaint
    : active ? T.text : (!muted && unread>0) ? T.accent : T.textDim;

  return (
    <div onClick={handleClick}
      onContextMenu={onContextMenu}
      onMouseEnter={()=>setHov(true)} onMouseLeave={()=>setHov(false)}
      onTouchStart={handleTouchStart} onTouchMove={handleTouchMove} onTouchEnd={handleTouchEnd}
      draggable={showDragHandle||undefined}
      onDragStart={showDragHandle?onDragStart:undefined}
      onDragEnd={showDragHandle?onDragEnd:undefined}
      onDragOver={showDragHandle?onDragOver:undefined}
      onDrop={showDragHandle?onDrop:undefined}
      style={{display:"flex",alignItems:"center",justifyContent:"space-between",
        padding:compact?(showDragHandle?"2px 8px 2px 8px":"2px 8px 2px 20px"):(showDragHandle?"4px 10px 4px 10px":"4px 10px 4px 24px"),margin:compact?"0px 4px":"1px 6px",borderRadius:4,cursor:"pointer",
        background:active?T.accentBg2:hov?T.border:"transparent",
        color:textColor,
        fontWeight:active||(unread>0&&!muted)?600:400,fontSize:compact?13:15,gap:compact?4:6,
        opacity:isDragging?0.45:left?0.55:muted?0.45:1,
        outline:isDragTarget?`2px solid ${T.accent}`:"none",transition:"opacity 0.1s",
        userSelect:"none",WebkitUserSelect:"none"}}>
      <span style={{display:"flex",alignItems:"center",gap:5,overflow:"hidden",minWidth:0}}>
        {showDragHandle&&(
          <span style={{fontSize:10,color:T.textFaint,cursor:"grab",flexShrink:0,userSelect:"none",
            lineHeight:1,letterSpacing:"-1px",opacity:hov?1:0.3,transition:"opacity 0.1s"}}
            onMouseEnter={e=>e.currentTarget.style.color=T.textDim}
            onMouseLeave={e=>e.currentTarget.style.color=T.textFaint}>⠿</span>
        )}
        {icon}
        <span style={{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",
          fontStyle:left?"italic":"normal"}}>{label}</span>
      </span>
      {unread>0&&!active&&!muted&&(
        <span style={{background:T.accent,color:T.bg,fontSize:11,fontWeight:800,
          borderRadius:10,padding:"1px 5px",minWidth:16,textAlign:"center",
          fontFamily:"'Inter var','Inter',sans-serif",flexShrink:0,lineHeight:"14px"}}>{unread>99?"99+":unread}</span>
      )}
    </div>
  );
}

// ─── Collapsible section header ───────────────────────────────────────────────
export function SectionHeader({ label, count, open, onToggle, compact, unread=0 }) {
  const T=useTheme();
  return (
    <div onClick={onToggle}
      style={{display:"flex",alignItems:"center",gap:4,padding:compact?"3px 8px 1px 10px":"5px 10px 2px 12px",
        cursor:"pointer",userSelect:"none"}}
      onMouseEnter={e=>e.currentTarget.style.background=T.border}
      onMouseLeave={e=>e.currentTarget.style.background="transparent"}>
      <span style={{fontSize:10,color:T.textFaint,transition:"transform 0.15s",
        display:"inline-block",transform:open?"rotate(90deg)":"rotate(0deg)"}}>▶</span>
      <span style={{fontFamily:"'Inter var','Inter',sans-serif",fontSize:11,fontWeight:700,
        color:T.textDim,textTransform:"uppercase",letterSpacing:"0.08em",flex:1}}>
        {label}
      </span>
      {!open&&unread>0&&(
        <span style={{background:T.accent,color:T.bg,fontSize:11,fontWeight:800,
          borderRadius:10,padding:"1px 5px",minWidth:17,textAlign:"center",flexShrink:0,
          fontFamily:"'Inter var','Inter',sans-serif"}}>
          {unread>99?"99+":unread}
        </span>
      )}
    </div>
  );
}
