import { useTheme } from "../theme.jsx";
import { MONO } from "../helpers.jsx";
import { CHAN_KEY, STATUS_CHAN, isChanName } from "../state.js";
import { SectionHeader, SidebarItem } from "./SidebarParts.jsx";
import { Avatar, StatusDot } from "./Avatar.jsx";

export function Sidebar(props) {
  const T = useTheme();
  const {
    isMobile,
    leftWidth,
    unreadOnly,
    setUnreadOnly,
    setSidebarOpen,
    setShowAddNet,
    networkOrder,
    networks,
    channels,
    unread,
    isMuted,
    collapsed,
    setCollapsed,
    compactMode,
    activeNet,
    activeChan,
    dispatch,
    loadChannelHistory,
    chanSortMode,
    messages,
    chanManualOrder,
    starred,
    ensureChan,
    draggingNetId,
    dragOverNetId,
    setDragOverNetId,
    setDraggingNetId,
    setCtxMenu,
    setNetSettings,
    presence,
    setChanCtxMenu,
    setDmCtxMenu,
    draggingChan,
    dragOverChan,
    setDraggingChan,
    setDragOverChan,
    setChanManualOrder,
    connections,
    me,
    setSettingsInitTab,
    setShowLogs,
    currentNick,
    onLogout,
    onAdmin,
  } = props;
  return (
      <div style={{
          width:isMobile?224:leftWidth,flexShrink:0,background:T.bgSide,borderRight:`1px solid ${T.border}`,
          display:"flex",flexDirection:"column",overflow:"hidden",
          ...(isMobile?{position:"fixed",top:0,left:0,height:"100dvh",zIndex:210,
            boxShadow:"4px 0 24px #00000060"}:{}),
        }}>

        {/* Logo + unread filter + mobile close */}
        <div style={{padding:"13px 14px 10px",borderBottom:`1px solid ${T.border}`,flexShrink:0,
          display:"flex",alignItems:"center",justifyContent:"space-between"}}>
          <div>
            <div style={{fontWeight:800,fontSize:16,letterSpacing:"-0.3px",color:T.textBright,
              fontFamily:"'Inter var','Inter',sans-serif",display:"flex",alignItems:"center",gap:8}}>
              <div style={{width:22,height:22,borderRadius:6,background:"linear-gradient(135deg,#7eb8f7,#7ef7d0)",
                display:"flex",alignItems:"center",justifyContent:"center",fontSize:13,fontWeight:900,color:"#0a1628"}}>K</div>
              KoreChat
              <button title={unreadOnly?"Show all channels":"Show unread only"}
                onClick={()=>setUnreadOnly(v=>!v)}
                style={{background:unreadOnly?T.accentBg:"transparent",border:`1px solid ${unreadOnly?T.accentDim:T.border}`,
                  borderRadius:5,color:unreadOnly?T.accent:T.textDim,fontSize:12,cursor:"pointer",
                  padding:"2px 7px",lineHeight:1,fontFamily:"'Inter var','Inter',sans-serif",
                  fontWeight:unreadOnly?700:400,flexShrink:0,transition:"all 0.15s"}}
                onMouseEnter={e=>{if(!unreadOnly)e.currentTarget.style.borderColor=T.accent;}}
                onMouseLeave={e=>{if(!unreadOnly)e.currentTarget.style.borderColor=T.border;}}>
                ● unread
              </button>
            </div>
            <div style={{fontSize:10,color:T.textGhost,marginTop:2,paddingLeft:30,
              fontFamily:"'Inter var','Inter',sans-serif",letterSpacing:"0.06em"}}>IRCv3</div>
          </div>
          {/* Mobile close button */}
          {isMobile&&(
            <button onClick={()=>setSidebarOpen(false)}
              style={{background:"transparent",border:"none",color:T.textDim,
                fontSize:21,cursor:"pointer",padding:"2px 4px",lineHeight:1}}>
              ✕
            </button>
          )}
        </div>

        {/* Add network button */}
        <button onClick={()=>setShowAddNet(true)}
          style={{margin:"8px 10px 4px",padding:"8px 12px",background:T.accentBg,
            border:`1px solid ${T.accentDim}`,borderRadius:6,color:T.accent,fontSize:14,
            cursor:"pointer",textAlign:"left",fontFamily:"'Inter var','Inter',sans-serif",
            display:"flex",alignItems:"center",gap:6,flexShrink:0}}
          onMouseEnter={e=>{e.currentTarget.style.background=T.accentBg2;}}
          onMouseLeave={e=>{e.currentTarget.style.background=T.accentBg;}}>
          ⊕ Add Network
        </button>

        {/* Network / channel list */}
        <div style={{flex:1,overflowY:"auto",paddingTop:4}}>
          {networkOrder.length===0&&(
            <div style={{...MONO,padding:"20px 14px",fontSize:13,color:T.textFaint,
              textAlign:"center",lineHeight:1.8}}>
              No networks yet.<br/>Click ⊕ Add Network<br/>to connect to IRC.
            </div>
          )}
          {/* ── All Unreads ── */}
          {(() => {
            const allUnreadItems = [];
            for (const netId of networkOrder) {
              const net = networks[netId];
              if (!net) continue;
              const allKeys = Object.keys(channels).filter(k => k.startsWith(netId + "::"));
              for (const k of allKeys) {
                const chanName = k.split("::")[1];
                if (chanName === STATUS_CHAN) continue;
                const count = unread[k] || 0;
                if (count > 0 && !isMuted(netId, chanName)) {
                  allUnreadItems.push({ netId, net, chanName, count });
                }
              }
            }
            if (allUnreadItems.length === 0) return null;
            allUnreadItems.sort((a, b) => b.count - a.count);
            const totalUnread = allUnreadItems.reduce((s, x) => s + x.count, 0);
            const sectionOpen = collapsed["all_unreads"] !== false;
            const toggleSection = () => setCollapsed(c => ({ ...c, all_unreads: c.all_unreads === false ? true : false }));
            return (
              <div style={{ marginBottom: 6 }}>
                <SectionHeader label="All Unreads" open={sectionOpen} onToggle={toggleSection} compact={compactMode} unread={totalUnread} />
                {sectionOpen && allUnreadItems.map(({ netId, net, chanName, count }) => {
                  const isActive = netId === activeNet && activeChan[netId] === chanName;
                  return (
                    <div key={CHAN_KEY(netId, chanName)}
                      onClick={() => {
                        dispatch({ type: "SET_ACTIVE_NET", id: netId });
                        dispatch({ type: "SET_ACTIVE_CHAN", netId, chan: chanName });
                        dispatch({ type: "CLEAR_UNREAD", netId, chan: chanName });
                        setSidebarOpen(false);
                        setTimeout(() => loadChannelHistory(netId, chanName), 100);
                      }}
                      style={{ display: "flex", alignItems: "center", padding: compactMode ? "2px 10px 2px 22px" : "3px 10px 3px 22px",
                        cursor: "pointer", borderRadius: 4, margin: "0 4px",
                        background: isActive ? T.accentBg2 : "transparent" }}
                      onMouseEnter={e => e.currentTarget.style.background = isActive ? T.accentBg2 : T.border}
                      onMouseLeave={e => e.currentTarget.style.background = isActive ? T.accentBg2 : "transparent"}>
                      <span style={{ ...MONO, fontSize: 12, flex: 1, overflow: "hidden", textOverflow: "ellipsis",
                        whiteSpace: "nowrap", color: isActive ? T.accent : T.textBright }}>
                        <span style={{ color: T.textFaint, fontSize: 10, marginRight: 5 }}>{net.name}</span>
                        {chanName}
                      </span>
                      {!isActive && (
                        <span style={{ background: T.accent, color: T.bg, fontSize: 11, fontWeight: 800,
                          borderRadius: 10, padding: "1px 5px", minWidth: 17, textAlign: "center", flexShrink: 0,
                          fontFamily: "'Inter var','Inter',sans-serif" }}>
                          {count > 99 ? "99+" : count}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })()}
          {networkOrder.map(netId => {
            const net=networks[netId];
            if (!net) return null;
            const isActiveNet=netId===activeNet;
            const activeChanName2=activeChan[netId];

            // Partition into server tab, channels, DMs
            const allKeys=Object.keys(channels).filter(k=>k.startsWith(netId+"::"));
            const allNames=allKeys.map(k=>k.split("::")[1]);

            const serverTab = allNames.includes(STATUS_CHAN) ? STATUS_CHAN : null;
            const hasUnread = n => (unread[CHAN_KEY(netId,n)]||0)>0;
            const keepWhenFiltered = n => !unreadOnly || hasUnread(n) || (isActiveNet&&n===activeChanName2);
            const sortMode = chanSortMode[netId] || "alpha";
            const sortChannelNames = (names) => {
              if (sortMode === "recent") {
                return [...names].sort((a,b) => {
                  const msgsA = messages[CHAN_KEY(netId,a)] || [];
                  const msgsB = messages[CHAN_KEY(netId,b)] || [];
                  const tA = msgsA.length ? (new Date(msgsA[msgsA.length-1].time||0).getTime()||0) : 0;
                  const tB = msgsB.length ? (new Date(msgsB[msgsB.length-1].time||0).getTime()||0) : 0;
                  return tB - tA;
                });
              }
              if (sortMode === "manual") {
                const order = chanManualOrder[netId] || [];
                return [...names].sort((a,b) => {
                  const ia = order.indexOf(a); const ib = order.indexOf(b);
                  if (ia===-1&&ib===-1) return a.localeCompare(b);
                  if (ia===-1) return 1; if (ib===-1) return -1;
                  return ia - ib;
                });
              }
              return [...names].sort((a,b) => a.localeCompare(b));
            };
            const starredNames = (starred[netId] || []).filter(n => keepWhenFiltered(n)).sort((a,b)=>a.localeCompare(b));
            const starredSet = new Set(starred[netId] || []);
            const chans = sortChannelNames(
              allNames.filter(n=>n!==STATUS_CHAN && isChanName(n) && !starredSet.has(n) && keepWhenFiltered(n))
            );
            const dms = sortChannelNames(
              allNames.filter(n=>n!==STATUS_CHAN && !isChanName(n) && !starredSet.has(n) && keepWhenFiltered(n))
            );

            const chansKey = netId+"::channels";
            const dmsKey   = netId+"::dms";
            const starredKey = netId+"::starred";
            const serverKey = netId+"::server";
            const chansOpen = collapsed[chansKey] !== false; // default open
            const dmsOpen   = collapsed[dmsKey]   !== false;
            const starredOpen = collapsed[starredKey] !== false;
            const serverOpen = collapsed[serverKey] !== false;
            const toggle = key => setCollapsed(c=>({...c,[key]:c[key]===false?true:false}));
            const totalServerUnread = allNames.reduce((sum,n)=>n===STATUS_CHAN?sum:sum+(unread[CHAN_KEY(netId,n)]||0),0);
            const starredUnread = starredNames.reduce((sum,n)=>isMuted(netId,n)?sum:sum+(unread[CHAN_KEY(netId,n)]||0),0);
            const chansUnread   = chans.reduce((sum,n)=>isMuted(netId,n)?sum:sum+(unread[CHAN_KEY(netId,n)]||0),0);
            const dmsUnread     = dms.reduce((sum,n)=>isMuted(netId,n)?sum:sum+(unread[CHAN_KEY(netId,n)]||0),0);

            const goTo = (chan) => {
              if (!channels[CHAN_KEY(netId, chan)]) ensureChan(netId, chan);
              dispatch({type:"SET_ACTIVE_NET",id:netId});
              dispatch({type:"SET_ACTIVE_CHAN",netId,chan});
              dispatch({type:"CLEAR_UNREAD",netId,chan});
              setSidebarOpen(false); // close mobile drawer on channel select
              setTimeout(() => loadChannelHistory(netId, chan), 100); // let messagesRef sync first
            };

            const isDraggingThis = draggingNetId === netId;
            const isDragTarget   = dragOverNetId === netId && draggingNetId !== netId;
            return (
              <div key={netId} style={{marginBottom:6, opacity:isDraggingThis?0.45:1,
                outline: isDragTarget?`2px solid ${T.accent}`:"none", borderRadius:6,
                transition:"opacity 0.1s"}}
                onDragOver={e=>{
                  if (draggingNetId && draggingNetId!==netId) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect="move";
                    setDragOverNetId(netId);
                  }
                }}
                onDragLeave={e=>{
                  if (!e.relatedTarget||!e.currentTarget.contains(e.relatedTarget)) setDragOverNetId(null);
                }}
                onDrop={e=>{
                  e.preventDefault();
                  setDragOverNetId(null);
                  const fromId=draggingNetId;
                  setDraggingNetId(null);
                  if (!fromId||fromId===netId) return;
                  const order=[...networkOrder];
                  const fromIdx=order.indexOf(fromId);
                  const toIdx=order.indexOf(netId);
                  if (fromIdx<0||toIdx<0) return;
                  order.splice(fromIdx,1);
                  order.splice(toIdx,0,fromId);
                  dispatch({type:"NET_REORDER",order});
                }}>
                {/* Network header */}
                <div style={{padding:"5px 10px 3px",display:"flex",alignItems:"center",gap:6,
                  cursor:"pointer",borderRadius:4,margin:"0 4px",
                  background:isActiveNet&&activeChanName2===STATUS_CHAN?T.accentBg2:"transparent"}}
                  onClick={()=>goTo(STATUS_CHAN)}
                  onContextMenu={e=>{e.preventDefault();setCtxMenu({x:e.clientX,y:e.clientY,net});}}
                  onMouseEnter={e=>e.currentTarget.style.background=T.border}
                  onMouseLeave={e=>e.currentTarget.style.background=isActiveNet&&activeChanName2===STATUS_CHAN?T.accentBg2:"transparent"}>
                  <span
                    draggable={true}
                    title="Drag to reorder"
                    onDragStart={e=>{
                      e.stopPropagation();
                      setDraggingNetId(netId);
                      e.dataTransfer.effectAllowed="move";
                      e.dataTransfer.setData("text/plain",netId);
                    }}
                    onDragEnd={()=>{ setDraggingNetId(null); setDragOverNetId(null); }}
                    style={{fontSize:11,color:T.textFaint,cursor:"grab",flexShrink:0,userSelect:"none",
                      lineHeight:1,padding:"1px 1px",letterSpacing:"-1px"}}
                    onMouseEnter={e=>e.currentTarget.style.color=T.textDim}
                    onMouseLeave={e=>e.currentTarget.style.color=T.textFaint}>⠿</span>
                  <span onClick={e=>{e.stopPropagation();toggle(serverKey);}}
                    style={{fontSize:9,color:T.textDim,cursor:"pointer",flexShrink:0,userSelect:"none",
                      display:"inline-block",transform:serverOpen?"rotate(90deg)":"rotate(0deg)",
                      transition:"transform 0.15s",lineHeight:1,padding:"1px 2px"}}
                    onMouseEnter={e=>e.currentTarget.style.color=T.text}
                    onMouseLeave={e=>e.currentTarget.style.color=T.textDim}>▶</span>
                  <StatusDot status={net.status||"disconnected"}/>
                  <span style={{...MONO,fontSize:12,fontWeight:700,color:isActiveNet?T.textBright:T.textDim,
                    flex:1,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",
                    textTransform:"uppercase",letterSpacing:"0.04em"}}>
                    {net.name}
                  </span>
                  {serverOpen?(
                    (unread[CHAN_KEY(netId,STATUS_CHAN)]||0)>0&&!(isActiveNet&&activeChanName2===STATUS_CHAN)&&(
                      <span style={{background:T.accent,color:T.bg,fontSize:11,fontWeight:800,
                        borderRadius:10,padding:"1px 5px",minWidth:17,textAlign:"center",flexShrink:0,
                        fontFamily:"'Inter var','Inter',sans-serif"}}>
                        {unread[CHAN_KEY(netId,STATUS_CHAN)]>99?"99+":unread[CHAN_KEY(netId,STATUS_CHAN)]}
                      </span>
                    )
                  ):(
                    totalServerUnread>0&&(
                      <span style={{background:T.accent,color:T.bg,fontSize:11,fontWeight:800,
                        borderRadius:10,padding:"1px 5px",minWidth:17,textAlign:"center",flexShrink:0,
                        fontFamily:"'Inter var','Inter',sans-serif"}}>
                        {totalServerUnread>99?"99+":totalServerUnread}
                      </span>
                    )
                  )}
                  {net.tls&&(
                    <span title="TLS encrypted" style={{fontSize:11,opacity:0.7,flexShrink:0}}>🔒</span>
                  )}
                  {!net.tls&&net.status==="connected"&&(
                    <span title="Unencrypted connection" style={{fontSize:11,opacity:0.5,flexShrink:0}}>🔓</span>
                  )}
                  {net.status==="connected"&&(
                    <span title="Connected" style={{fontSize:10,color:T.green,flexShrink:0}}>●</span>
                  )}
                  {net.status==="connecting"&&(
                    <span title="Connecting…" style={{fontSize:10,color:T.amber,flexShrink:0}}>●</span>
                  )}
                  {(net.status==="disconnected"||net.status==="error")&&(
                    <span title={net.status==="error"?"Connection error — will retry":"Disconnected"} style={{fontSize:10,color:T.red+"99",flexShrink:0}}>●</span>
                  )}
                  <span title="Settings" onClick={e=>{e.stopPropagation();setNetSettings(net);}}
                    style={{fontSize:16,opacity:0.4,cursor:"pointer",flexShrink:0,lineHeight:1,
                      padding:"1px 2px",borderRadius:3}}
                    onMouseEnter={e=>e.currentTarget.style.opacity="1"}
                    onMouseLeave={e=>e.currentTarget.style.opacity="0.4"}>⚙</span>
                </div>

                {/* Indented content under this network */}
                {serverOpen&&<div style={{borderLeft:`1px solid ${T.borderFaint}`,marginLeft:14,paddingLeft:2}}>

                {/* Starred section */}
                {starredNames.length>0&&(
                  <>
                    <SectionHeader label="Starred" count={starredNames.length}
                      open={starredOpen} onToggle={()=>toggle(starredKey)} compact={compactMode} unread={starredUnread}/>
                    {starredOpen&&starredNames.map(name=>{
                      const isChannel = isChanName(name);
                      const chanLeft = isChannel && channels[CHAN_KEY(netId,name)]?.left;
                      const pres = !isChannel ? presence[netId]?.[name] : undefined;
                      return (
                        <SidebarItem key={name} chanName={name} kind={isChannel?"channel":"dm"}
                          active={isActiveNet&&name===activeChanName2}
                          unread={unread[CHAN_KEY(netId,name)]||0}
                          left={!!chanLeft}
                          muted={isMuted(netId,name)}
                          online={pres==="online"?true:pres==="offline"?false:undefined}
                          compact={compactMode}
                          onClick={()=>goTo(name)}
                          onContextMenu={e=>{
                            e.preventDefault();
                            if (isChannel) setChanCtxMenu({x:e.clientX,y:e.clientY,netId,chan:name,left:!!chanLeft});
                            else setDmCtxMenu({x:e.clientX,y:e.clientY,netId,nick:name});
                          }}/>
                      );
                    })}
                  </>
                )}

                {/* Channels section */}
                {chans.length>0&&(
                  <>
                    <SectionHeader label="Channels" count={chans.length}
                      open={chansOpen} onToggle={()=>toggle(chansKey)} compact={compactMode} unread={chansUnread}/>
                    {chansOpen&&chans.map(chanName=>{
                        const chanLeft = channels[CHAN_KEY(netId,chanName)]?.left;
                        const isManual = sortMode==="manual";
                        const isChanDragging = isManual&&draggingChan?.netId===netId&&draggingChan?.name===chanName;
                        const isChanTarget = isManual&&dragOverChan?.netId===netId&&dragOverChan?.name===chanName&&draggingChan?.name!==chanName;
                        return (
                          <SidebarItem key={chanName} chanName={chanName} kind="channel"
                            active={isActiveNet&&chanName===activeChanName2}
                            unread={unread[CHAN_KEY(netId,chanName)]||0}
                            left={!!chanLeft}
                            muted={isMuted(netId,chanName)}
                            compact={compactMode}
                            showDragHandle={isManual}
                            isDragging={isChanDragging}
                            isDragTarget={isChanTarget}
                            onClick={()=>goTo(chanName)}
                            onContextMenu={e=>{e.preventDefault();setChanCtxMenu({x:e.clientX,y:e.clientY,netId,chan:chanName,left:!!chanLeft});}}
                            onDragStart={e=>{e.stopPropagation();setDraggingChan({netId,name:chanName});e.dataTransfer.effectAllowed="move";e.dataTransfer.setData("text/plain",chanName);}}
                            onDragEnd={()=>{setDraggingChan(null);setDragOverChan(null);}}
                            onDragOver={e=>{e.preventDefault();e.stopPropagation();e.dataTransfer.dropEffect="move";setDragOverChan({netId,name:chanName});}}
                            onDrop={e=>{
                              e.preventDefault();e.stopPropagation();
                              const src=draggingChan?.name;
                              setDraggingChan(null);setDragOverChan(null);
                              if (!src||src===chanName) return;
                              setChanManualOrder(prev=>{
                                const allN=Object.keys(channels).filter(k=>k.startsWith(netId+"::")).map(k=>k.split("::")[1]).filter(n=>n!==STATUS_CHAN);
                                const base=prev[netId]||[...allN].sort((a,b)=>a.localeCompare(b));
                                const order=[...base];
                                allN.forEach(n=>{if(!order.includes(n))order.push(n);});
                                const fi=order.indexOf(src),ti=order.indexOf(chanName);
                                if(fi<0||ti<0) return prev;
                                order.splice(fi,1);order.splice(ti,0,src);
                                return {...prev,[netId]:order};
                              });
                            }}/>
                        );
                      })}
                  </>
                )}

                {/* DMs section */}
                {dms.length>0&&(
                  <>
                    <SectionHeader label="Messages" count={dms.length}
                      open={dmsOpen} onToggle={()=>toggle(dmsKey)} compact={compactMode} unread={dmsUnread}/>
                    {dmsOpen&&dms.map(chanName=>{
                      const pres=presence[netId]?.[chanName];
                      const isManual = sortMode==="manual";
                      const isDmDragging = isManual&&draggingChan?.netId===netId&&draggingChan?.name===chanName;
                      const isDmTarget = isManual&&dragOverChan?.netId===netId&&dragOverChan?.name===chanName&&draggingChan?.name!==chanName;
                      return (
                        <SidebarItem key={chanName} chanName={chanName} kind="dm"
                          active={isActiveNet&&chanName===activeChanName2}
                          unread={unread[CHAN_KEY(netId,chanName)]||0}
                          muted={isMuted(netId,chanName)}
                          online={pres==="online"?true:pres==="offline"?false:undefined}
                          compact={compactMode}
                          showDragHandle={isManual}
                          isDragging={isDmDragging}
                          isDragTarget={isDmTarget}
                          onClick={()=>goTo(chanName)}
                          onContextMenu={e=>{e.preventDefault();setDmCtxMenu({x:e.clientX,y:e.clientY,netId,nick:chanName});}}
                          onDragStart={e=>{e.stopPropagation();setDraggingChan({netId,name:chanName});e.dataTransfer.effectAllowed="move";e.dataTransfer.setData("text/plain",chanName);}}
                          onDragEnd={()=>{setDraggingChan(null);setDragOverChan(null);}}
                          onDragOver={e=>{e.preventDefault();e.stopPropagation();e.dataTransfer.dropEffect="move";setDragOverChan({netId,name:chanName});}}
                          onDrop={e=>{
                            e.preventDefault();e.stopPropagation();
                            const src=draggingChan?.name;
                            setDraggingChan(null);setDragOverChan(null);
                            if (!src||src===chanName) return;
                            setChanManualOrder(prev=>{
                              const allN=Object.keys(channels).filter(k=>k.startsWith(netId+"::")).map(k=>k.split("::")[1]).filter(n=>n!==STATUS_CHAN);
                              const base=prev[netId]||[...allN].sort((a,b)=>a.localeCompare(b));
                              const order=[...base];
                              allN.forEach(n=>{if(!order.includes(n))order.push(n);});
                              const fi=order.indexOf(src),ti=order.indexOf(chanName);
                              if(fi<0||ti<0) return prev;
                              order.splice(fi,1);order.splice(ti,0,src);
                              return {...prev,[netId]:order};
                            });
                          }}/>
                      );
                    })}
                  </>
                )}

                {/* Join channel */}
                {net.status==="connected"&&(
                  <div style={{...MONO,padding:"3px 10px 3px 24px",fontSize:13,
                    color:T.textDim,cursor:"pointer",marginTop:2}}
                    onClick={()=>{
                      const ch=prompt("Channel to join:");
                      if (!ch) return;
                      connections.current[netId]?.send(`JOIN ${isChanName(ch)?ch:"#"+ch}`);
                    }}
                    onMouseEnter={e=>e.currentTarget.style.color=T.accent}
                    onMouseLeave={e=>e.currentTarget.style.color=T.textDim}>
                    + join channel
                  </div>
                )}

                </div>}{/* end indent wrapper */}
              </div>
            );
          })}
        </div>

        {/* User footer */}
        <div style={{padding:"9px 12px",borderTop:`1px solid ${T.borderFaint}`,flexShrink:0}}>
          <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:me?.role==="admin"?7:0}}>
            <div style={{cursor:"pointer",flexShrink:0}} onClick={()=>{ setSettingsInitTab("profile"); setShowLogs(true); }}
              title="Edit profile">
              <Avatar nick={me?.username||"?"} size={28}/>
            </div>
            <div style={{flex:1,overflow:"hidden",cursor:"pointer"}} onClick={()=>{ setSettingsInitTab("profile"); setShowLogs(true); }}>
              <div style={{...MONO,fontSize:14,fontWeight:600,color:T.text,
                overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                {me?.display_name||me?.username||""}
              </div>
              {currentNick&&currentNick!==me?.username&&(
                <div style={{fontSize:12,color:T.textFaint,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                  IRC: {currentNick}
                </div>
              )}
            </div>
            <button onClick={onLogout} title="Sign out"
              style={{background:"transparent",border:"none",color:T.textFaint,fontSize:15,
                cursor:"pointer",padding:"2px 4px",flexShrink:0}}
              onMouseEnter={e=>e.currentTarget.style.color=T.red}
              onMouseLeave={e=>e.currentTarget.style.color=T.textFaint}>⏏</button>
          </div>
          {me?.role==="admin"&&(
            <button onClick={onAdmin}
              style={{...MONO,width:"100%",background:T.amberBg,border:`1px solid ${T.amberBorder}`,
                borderRadius:5,color:T.amber+"88",fontSize:12,padding:"5px 8px",cursor:"pointer",
                textAlign:"left"}}
              onMouseEnter={e=>{e.currentTarget.style.background=T.amberBg;e.currentTarget.style.color=T.amber;}}
              onMouseLeave={e=>{e.currentTarget.style.background=T.amberBg;e.currentTarget.style.color=T.amber+"88";}}>
              ⚙ Admin Panel
            </button>
          )}
          <button onClick={()=>{ setSettingsInitTab("browse"); setShowLogs(true); }}
            style={{...MONO,width:"100%",background:"transparent",
              border:`1px solid ${T.borderFaint}`,marginTop:me?.role==="admin"?5:0,
              borderRadius:5,color:T.textFaint,fontSize:12,padding:"5px 8px",cursor:"pointer",
              textAlign:"left"}}
            onMouseEnter={e=>{e.currentTarget.style.borderColor=T.border;e.currentTarget.style.color=T.text;}}
            onMouseLeave={e=>{e.currentTarget.style.borderColor=T.borderFaint;e.currentTarget.style.color=T.textFaint;}}>
            ⚙ Settings
          </button>
        </div>
      </div>
  );
}
