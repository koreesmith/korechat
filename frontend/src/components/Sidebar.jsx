import { useState } from "react";
import { useTheme } from "../theme.jsx";
import { MONO } from "../helpers.jsx";
import { STATUS_CHAN, CHAN_KEY, isChanName } from "../state.js";
import { SidebarItem } from "./SidebarParts.jsx";
import { StatusDot, Avatar } from "./Avatar.jsx";

// Hover-only controls (drag handles, settings, join) are hidden until the row
// or network header is hovered. Touch screens have no hover, so they always
// show there.
const SIDEBAR_CSS = `
.kc-sb-hv{opacity:0;transition:opacity .12s}
.kc-sb-hp:hover .kc-sb-hv,.kc-sb-hp:focus-within .kc-sb-hv{opacity:.7}
.kc-sb-hp .kc-sb-hv:hover{opacity:1}
@media (hover:none){.kc-sb-hv{opacity:.7}}
`;

function Badge({ n, T }) {
  return (
    <span style={{background:T.accent,color:T.bg,fontSize:11,fontWeight:800,borderRadius:10,
      padding:"1px 6px",minWidth:18,textAlign:"center",flexShrink:0,lineHeight:"14px",
      fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>{n>99?"99+":n}</span>
  );
}

export function Sidebar(props) {
  const T = useTheme();
  const {
    isMobile, leftWidth, unreadOnly, setUnreadOnly, setSidebarOpen, setShowAddNet,
    networkOrder, networks, channels, unread, mentions, isMuted, collapsed, setCollapsed,
    compactMode, activeNet, activeChan, dispatch, loadChannelHistory, chanSortMode, messages,
    chanManualOrder, starred, ensureChan, draggingNetId, dragOverNetId, setDragOverNetId,
    setDraggingNetId, setCtxMenu, setNetSettings, presence, setChanCtxMenu, setDmCtxMenu,
    draggingChan, dragOverChan, setDraggingChan, setDragOverChan, setChanManualOrder,
    connections, me, onMarkAllRead, onMentions, setSettingsInitTab, setShowLogs, currentNick, onLogout, onAdmin,
  } = props;
  const [menuOpen, setMenuOpen] = useState(false);

  // Total unread across every network, without status. A muted window still
  // counts as unread in its own row but adds only the lines that mention you.
  let totalUnread = 0;
  for (const [k, n] of Object.entries(unread)) {
    const [netId, chan] = k.split("::");
    if (chan === STATUS_CHAN || !channels[k]) continue;
    totalUnread += isMuted(netId, chan) ? Math.min(n || 0, mentions[k] || 0) : n || 0;
  }

  const toggle = key => setCollapsed(c => ({ ...c, [key]: c[key] === false ? true : false }));

  const openSettings = tab => { setSettingsInitTab(tab); setShowLogs(true); setMenuOpen(false); };

  return (
    <div className={isMobile?"kc-drawer":undefined} style={{
      width:isMobile?"min(280px, 86vw)":leftWidth,flexShrink:0,background:T.bgSide,borderRight:`1px solid ${T.border}`,
      display:"flex",flexDirection:"column",overflow:"hidden",
      ...(isMobile?{position:"fixed",top:0,left:0,bottom:"var(--kc-kb, 0px)",height:"auto",zIndex:210,boxShadow:"4px 0 24px #00000060",
        paddingTop:"env(safe-area-inset-top)",paddingBottom:"env(safe-area-inset-bottom)",paddingLeft:"env(safe-area-inset-left)"}:{}),
    }}>
      <style>{SIDEBAR_CSS}</style>

      {/* Header: product name, unread filter, mobile close */}
      <div style={{padding:"12px 12px 10px",flexShrink:0,display:"flex",alignItems:"center",gap:8}}>
        <div style={{width:22,height:22,borderRadius:6,background:"linear-gradient(135deg,#7eb8f7,#7ef7d0)",
          display:"flex",alignItems:"center",justifyContent:"center",fontSize:13,fontWeight:900,
          color:"#0a1628",flexShrink:0}}>K</div>
        <div style={{...MONO,fontWeight:800,fontSize:16,letterSpacing:"-0.3px",color:T.textBright,flex:1}}>KoreChat</div>
        <button title={unreadOnly?"Showing unread only. Click to show everything":"Show only windows with unread messages"}
          onClick={()=>setUnreadOnly(v=>!v)}
          style={{...MONO,display:"flex",alignItems:"center",gap:5,cursor:"pointer",borderRadius:12,
            padding:"3px 9px",fontSize:12,fontWeight:unreadOnly?700:500,lineHeight:1,
            background:unreadOnly?T.accent:"transparent",color:unreadOnly?T.bg:totalUnread>0?T.textBright:T.textDim,
            border:`1px solid ${unreadOnly?T.accent:T.border}`}}>
          <span style={{fontSize:8}}>●</span>{totalUnread>0?(totalUnread>99?"99+":totalUnread):"unread"}
        </button>
        {isMobile&&(
          <button onClick={()=>setSidebarOpen(false)}
            style={{background:"transparent",border:"none",color:T.textDim,fontSize:21,cursor:"pointer",
              padding:"2px 4px",lineHeight:1}}>✕</button>
        )}
      </div>

      {props.topCard}

      {/* Networks and their windows */}
      <div className="kc-vscroll" style={{flex:1,overflowY:"auto",paddingTop:2}}>
        {networkOrder.length===0&&(
          <div style={{...MONO,padding:"20px 14px",fontSize:13,color:T.textFaint,textAlign:"center",lineHeight:1.8}}>
            No networks yet.<br/>Use Add network below<br/>to connect to IRC.
          </div>
        )}
        {networkOrder.map(netId => {
          const net = networks[netId];
          if (!net) return null;
          return <NetworkBlock key={netId} netId={netId} net={net} T={T} toggle={toggle} {...props} />;
        })}
        <div onClick={()=>{ setShowAddNet(true); setSidebarOpen(false); }}
          style={{...MONO,display:"flex",alignItems:"center",gap:8,margin:"6px 8px 8px",
            padding:isMobile?"9px 12px":"5px 10px",borderRadius:6,cursor:"pointer",
            fontSize:compactMode?13:14,color:T.textFaint}}
          onMouseEnter={e=>{e.currentTarget.style.background=T.border;e.currentTarget.style.color=T.textDim;}}
          onMouseLeave={e=>{e.currentTarget.style.background="transparent";e.currentTarget.style.color=T.textFaint;}}>
          <span style={{width:18,textAlign:"center",fontSize:16,lineHeight:1}}>+</span>Add network
        </div>
      </div>

      {/* Footer: you, with one menu for settings, admin and sign out */}
      <div style={{position:"relative",padding:"8px 10px",borderTop:`1px solid ${T.borderFaint}`,flexShrink:0,
        display:"flex",alignItems:"center",gap:8}}>
        <div onClick={()=>openSettings("profile")} title="Edit profile"
          style={{display:"flex",alignItems:"center",gap:8,flex:1,minWidth:0,cursor:"pointer"}}>
          <Avatar nick={me?.username||"?"} size={26}/>
          <div style={{minWidth:0}}>
            <div style={{...MONO,fontSize:14,fontWeight:600,color:T.text,overflow:"hidden",
              textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{me?.display_name||me?.username||""}</div>
            {currentNick&&currentNick!==me?.username&&(
              <div style={{fontSize:11,color:T.textFaint,overflow:"hidden",textOverflow:"ellipsis",
                whiteSpace:"nowrap"}}>IRC: {currentNick}</div>
            )}
          </div>
        </div>
        <button title="Settings, admin, sign out" onClick={()=>setMenuOpen(o=>!o)}
          style={{background:menuOpen?T.border:"transparent",border:"none",color:T.textDim,fontSize:18,
            cursor:"pointer",padding:"2px 8px",borderRadius:5,lineHeight:1.2,flexShrink:0}}>⋯</button>
        {menuOpen&&(
          <>
            <div onClick={()=>setMenuOpen(false)} style={{position:"fixed",inset:0,zIndex:5}}/>
            <div style={{position:"absolute",right:8,bottom:"calc(100% + 4px)",zIndex:6,minWidth:170,
              background:T.bgPanel,border:`1px solid ${T.borderMid}`,borderRadius:8,padding:4,
              boxShadow:"0 6px 24px #00000070"}}>
              <MenuRow T={T} label="Mentions" onClick={()=>{setMenuOpen(false);onMentions();}}/>
              <MenuRow T={T} label="Mark everything as read" onClick={()=>{setMenuOpen(false);onMarkAllRead();}}/>
              <MenuRow T={T} label="Settings" onClick={()=>openSettings("profile")}/>
              {me?.role==="admin"&&<MenuRow T={T} label="Admin panel" onClick={()=>{setMenuOpen(false);onAdmin();}}/>}
              <MenuRow T={T} label="Sign out" danger onClick={()=>{setMenuOpen(false);onLogout();}}/>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function MenuRow({ T, label, onClick, danger }) {
  const [hov, setHov] = useState(false);
  return (
    <div onClick={onClick} onMouseEnter={()=>setHov(true)} onMouseLeave={()=>setHov(false)}
      style={{...MONO,padding:"7px 10px",fontSize:14,borderRadius:5,cursor:"pointer",
        background:hov?T.border:"transparent",color:danger?T.red:T.text}}>{label}</div>
  );
}

// One network: a header row, then a single flat list of its windows.
// Starred windows come first, then channels, then direct messages, separated
// by space instead of headings.
function NetworkBlock(p) {
  const {
    netId, net, T, toggle, isMobile, compactMode, unreadOnly, setSidebarOpen, networkOrder,
    channels, unread, mentions, isMuted, collapsed, activeNet, activeChan, dispatch,
    loadChannelHistory, chanSortMode, messages, chanManualOrder, starred, ensureChan,
    draggingNetId, dragOverNetId, setDragOverNetId, setDraggingNetId, setCtxMenu, setNetSettings,
    presence, setChanCtxMenu, setDmCtxMenu, draggingChan, dragOverChan, setDraggingChan,
    setDragOverChan, setChanManualOrder, connections,
  } = p;

  const isActiveNet = netId === activeNet;
  const activeName = activeChan[netId];
  const serverKey = netId + "::server";
  const open = collapsed[serverKey] !== false;

  const allNames = Object.keys(channels).filter(k => k.startsWith(netId + "::")).map(k => k.split("::")[1]);
  const hasUnread = n => (unread[CHAN_KEY(netId, n)] || 0) > 0;
  const keep = n => !unreadOnly || hasUnread(n) || (isActiveNet && n === activeName);
  const sortMode = chanSortMode[netId] || "alpha";

  const sortNames = names => {
    if (sortMode === "recent") {
      const last = n => {
        const m = messages[CHAN_KEY(netId, n)] || [];
        return m.length ? (new Date(m[m.length - 1].time || 0).getTime() || 0) : 0;
      };
      return [...names].sort((a, b) => last(b) - last(a));
    }
    if (sortMode === "manual") {
      const order = chanManualOrder[netId] || [];
      return [...names].sort((a, b) => {
        const ia = order.indexOf(a), ib = order.indexOf(b);
        if (ia === -1 && ib === -1) return a.localeCompare(b);
        if (ia === -1) return 1;
        if (ib === -1) return -1;
        return ia - ib;
      });
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  };

  const starredSet = new Set(starred[netId] || []);
  const starredNames = (starred[netId] || []).filter(keep).sort((a, b) => a.localeCompare(b));
  const rest = allNames.filter(n => n !== STATUS_CHAN && !starredSet.has(n) && keep(n));
  const chans = sortNames(rest.filter(isChanName));
  const dms = sortNames(rest.filter(n => !isChanName(n)));
  const groups = [starredNames, chans, dms].filter(g => g.length > 0);

  const totalUnread = allNames.reduce(
    (sum, n) => {
      if (n === STATUS_CHAN) return sum;
      const k = CHAN_KEY(netId, n), u = unread[k] || 0;
      return sum + (isMuted(netId, n) ? Math.min(u, mentions[k] || 0) : u);
    }, 0);
  const statusUnread = unread[CHAN_KEY(netId, STATUS_CHAN)] || 0;
  const statusActive = isActiveNet && activeName === STATUS_CHAN;

  const goTo = chan => {
    if (!channels[CHAN_KEY(netId, chan)]) ensureChan(netId, chan);
    dispatch({ type: "SET_ACTIVE_NET", id: netId });
    dispatch({ type: "SET_ACTIVE_CHAN", netId, chan });
    dispatch({ type: "CLEAR_UNREAD", netId, chan });
    setSidebarOpen(false);
    setTimeout(() => loadChannelHistory(netId, chan), 100);
  };

  const reorder = (src, target) => {
    setChanManualOrder(prev => {
      const all = allNames.filter(n => n !== STATUS_CHAN);
      const order = [...(prev[netId] || [...all].sort((a, b) => a.localeCompare(b)))];
      all.forEach(n => { if (!order.includes(n)) order.push(n); });
      const from = order.indexOf(src), to = order.indexOf(target);
      if (from < 0 || to < 0) return prev;
      order.splice(from, 1);
      order.splice(to, 0, src);
      return { ...prev, [netId]: order };
    });
  };

  const renderRow = name => {
    const isChannel = isChanName(name);
    const left = isChannel && !!channels[CHAN_KEY(netId, name)]?.left;
    const pres = isChannel ? undefined : presence[netId]?.[name];
    const manual = sortMode === "manual";
    const dragging = manual && draggingChan?.netId === netId && draggingChan?.name === name;
    const target = manual && dragOverChan?.netId === netId && dragOverChan?.name === name && draggingChan?.name !== name;
    return (
      <SidebarItem key={name} netId={netId} chanName={name} kind={isChannel ? "channel" : "dm"}
        active={isActiveNet && name === activeName}
        unread={unread[CHAN_KEY(netId, name)] || 0}
        mentions={mentions[CHAN_KEY(netId, name)] || 0}
        left={left} muted={isMuted(netId, name)}
        online={pres === "online" ? true : pres === "offline" ? false : undefined}
        compact={compactMode} mobile={isMobile}
        showDragHandle={manual} isDragging={dragging} isDragTarget={target}
        onClick={() => goTo(name)}
        onContextMenu={e => {
          e.preventDefault();
          if (isChannel) setChanCtxMenu({ x: e.clientX, y: e.clientY, netId, chan: name, left });
          else setDmCtxMenu({ x: e.clientX, y: e.clientY, netId, nick: name });
        }}
        onDragStart={e => {
          e.stopPropagation();
          setDraggingChan({ netId, name });
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", name);
        }}
        onDragEnd={() => { setDraggingChan(null); setDragOverChan(null); }}
        onDragOver={e => {
          e.preventDefault(); e.stopPropagation();
          e.dataTransfer.dropEffect = "move";
          setDragOverChan({ netId, name });
        }}
        onDrop={e => {
          e.preventDefault(); e.stopPropagation();
          const src = draggingChan?.name;
          setDraggingChan(null); setDragOverChan(null);
          if (src && src !== name) reorder(src, name);
        }}/>
    );
  };

  const dropNet = e => {
    e.preventDefault();
    setDragOverNetId(null);
    const from = draggingNetId;
    setDraggingNetId(null);
    if (!from || from === netId) return;
    const order = [...networkOrder];
    const fi = order.indexOf(from), ti = order.indexOf(netId);
    if (fi < 0 || ti < 0) return;
    order.splice(fi, 1);
    order.splice(ti, 0, from);
    dispatch({ type: "NET_REORDER", order });
  };

  const joinChannel = e => {
    e.stopPropagation();
    const ch = prompt("Channel to join:");
    if (!ch) return;
    connections.current[netId]?.send(`JOIN ${isChanName(ch) ? ch : "#" + ch}`);
  };

  const tip = `${net.host || net.name} (${net.status || "disconnected"}${net.tls ? ", encrypted" : ", not encrypted"})`;
  const dragged = draggingNetId === netId;
  const dropTarget = dragOverNetId === netId && draggingNetId !== netId;
  const hint = { fontSize: 16, cursor: "pointer", flexShrink: 0, lineHeight: 1, padding: "0 3px", color: T.textDim };

  return (
    <div style={{ marginBottom: 8, opacity: dragged ? 0.45 : 1, borderRadius: 6, transition: "opacity 0.1s",
        outline: dropTarget ? `2px solid ${T.accent}` : "none" }}
      onDragOver={e => {
        if (draggingNetId && draggingNetId !== netId) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          setDragOverNetId(netId);
        }
      }}
      onDragLeave={e => { if (!e.relatedTarget || !e.currentTarget.contains(e.relatedTarget)) setDragOverNetId(null); }}
      onDrop={dropNet}>

      {/* Network header: opens the server window; controls appear on hover */}
      <div className="kc-sb-hp" title={tip}
        onClick={() => goTo(STATUS_CHAN)}
        onContextMenu={e => { e.preventDefault(); setCtxMenu({ x: e.clientX, y: e.clientY, net }); }}
        style={{ display: "flex", alignItems: "center", gap: 7, margin: "0 8px",
          padding: isMobile ? "9px 12px" : compactMode ? "3px 10px" : "5px 10px", borderRadius: 6, cursor: "pointer",
          background: statusActive ? T.accent : "transparent", color: statusActive ? T.bg : undefined }}
        onMouseEnter={e => { if (!statusActive) e.currentTarget.style.background = T.border; }}
        onMouseLeave={e => { if (!statusActive) e.currentTarget.style.background = "transparent"; }}>
        <span className="kc-sb-hv" draggable title="Drag to reorder"
          onDragStart={e => {
            e.stopPropagation();
            setDraggingNetId(netId);
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", netId);
          }}
          onDragEnd={() => { setDraggingNetId(null); setDragOverNetId(null); }}
          style={{ fontSize: 11, cursor: "grab", flexShrink: 0, userSelect: "none", marginLeft: -6, marginRight: -4 }}>⠿</span>
        <span onClick={e => { e.stopPropagation(); toggle(serverKey); }}
          style={{ fontSize: 9, color: statusActive ? T.bg : T.textDim, cursor: "pointer", flexShrink: 0,
            userSelect: "none", display: "inline-block", transform: open ? "rotate(90deg)" : "none",
            transition: "transform 0.15s", padding: "2px 3px" }}>▶</span>
        <StatusDot status={net.status || "disconnected"}/>
        <span style={{ ...MONO, flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
          fontSize: compactMode ? 13 : 14, fontWeight: 700,
          color: statusActive ? T.bg : isActiveNet ? T.textBright : T.textDim }}>
          {net.name}
          {!net.tls && <span title="Not encrypted" style={{ fontSize: 11, opacity: 0.6, marginLeft: 6 }}>🔓</span>}
        </span>
        {(open ? statusUnread : totalUnread + statusUnread) > 0 && !statusActive &&
          <Badge n={open ? statusUnread : totalUnread + statusUnread} T={T}/>}
        {net.status === "connected" &&
          <span className="kc-sb-hv" title="Join channel" onClick={joinChannel} style={hint}>+</span>}
        <span className="kc-sb-hv" title="Network settings"
          onClick={e => { e.stopPropagation(); setNetSettings(net); }} style={hint}>⚙</span>
      </div>

      {open && groups.map((names, i) => (
        <div key={i} style={{ marginTop: i === 0 ? 2 : 8 }}>{names.map(renderRow)}</div>
      ))}
    </div>
  );
}
