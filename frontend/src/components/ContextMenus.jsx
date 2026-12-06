import { LEVELS, LEVEL_LABEL, levelFor } from "../notifyRules.js";
import { Avatar } from "./Avatar.jsx";
import { CtxItem } from "./SidebarParts.jsx";
import { useTheme } from "../theme.jsx";
import { MONO } from "../helpers.jsx";

export function ContextMenus(props) {
  const T = useTheme();
  const { notifPrefs, saveNotifPrefs, openProfile, activeMembers, activeNet, openQuery, chanCtxMenu, setChanCtxMenu, isStarred, toggleStar, isMuted, toggleMute, isDefault, toggleDefault, connections, dispatch, dmCtxMenu, setDmCtxMenu, ensureChan, setIgnoredNicks, monitorUnsupportedRef, msgNickMenu, setMsgNickMenu, channels } = props;
  // Mentions only, then every message, then nothing, then back.
  const cycleLevel = (netId, name, isDM) => {
    const key = `${netId}::${name}`;
    const cur = levelFor(notifPrefs, key, isDM, false);
    const next = LEVELS[(LEVELS.indexOf(cur) + 1) % LEVELS.length];
    saveNotifPrefs({ ...notifPrefs, levels: { ...(notifPrefs.levels || {}), [key]: next } });
  };
return (
    <>
      {/* ── Channel context menu ── */}
      {chanCtxMenu&&(
        <div style={{position:"fixed",inset:0,zIndex:220}} onClick={()=>setChanCtxMenu(null)}>
          <div style={{position:"fixed",left:chanCtxMenu.x,top:chanCtxMenu.y,zIndex:221,
            background:T.bgPanel,border:`1px solid ${T.border}`,
            borderRadius:6,boxShadow:"0 4px 20px #0006",minWidth:160,padding:4}}
            onClick={e=>e.stopPropagation()}>
            {/* Header */}
            <div style={{padding:"6px 12px 4px",borderBottom:`1px solid ${T.borderFaint}`,
              marginBottom:2}}>
              <span style={{...MONO,fontSize:12,color:T.textDim}}>{chanCtxMenu.chan}</span>
            </div>
            <CtxItem icon={isStarred(chanCtxMenu.netId,chanCtxMenu.chan)?"★":"☆"}
              label={isStarred(chanCtxMenu.netId,chanCtxMenu.chan)?"Unstar":"Star"}
              onClick={()=>{toggleStar(chanCtxMenu.netId,chanCtxMenu.chan);setChanCtxMenu(null);}}/>
            <CtxItem icon="🔔" label={`Notifications: ${LEVEL_LABEL[levelFor(notifPrefs,`${chanCtxMenu.netId}::${chanCtxMenu.chan}`,false,false)]}`}
              onClick={()=>cycleLevel(chanCtxMenu.netId,chanCtxMenu.chan,false)}/>
            <CtxItem icon={isMuted(chanCtxMenu.netId,chanCtxMenu.chan)?"🔔":"🔕"}
              label={isMuted(chanCtxMenu.netId,chanCtxMenu.chan)?"Unmute":"Mute"}
              onClick={()=>{toggleMute(chanCtxMenu.netId,chanCtxMenu.chan);setChanCtxMenu(null);}}/>
            <CtxItem icon="⚑"
              label={isDefault(chanCtxMenu.netId,chanCtxMenu.chan)?"Remove Default":"Set as Default"}
              onClick={()=>{toggleDefault(chanCtxMenu.netId,chanCtxMenu.chan);setChanCtxMenu(null);}}/>
            {chanCtxMenu.left ? (
              <CtxItem color={T.green} icon="↩" label="Rejoin Channel" onClick={()=>{
                const c=connections.current[chanCtxMenu.netId];
                if (c) c.send(`JOIN ${chanCtxMenu.chan}`);
                setChanCtxMenu(null);
              }}/>
            ) : (
              <CtxItem color={T.red} icon="✕" label="Leave Channel" onClick={()=>{
                const c=connections.current[chanCtxMenu.netId];
                if (c) c.send(`PART ${chanCtxMenu.chan} :Leaving`);
                setChanCtxMenu(null);
              }}/>
            )}
            <CtxItem icon="🗑" label="Close & Remove" color={T.textDim} onClick={()=>{
              dispatch({type:"CHAN_PART_REMOVE",netId:chanCtxMenu.netId,chan:chanCtxMenu.chan});
              setChanCtxMenu(null);
            }}/>
          </div>
        </div>
      )}

      {/* ── DM context menu ── */}
      {dmCtxMenu&&(
        <div style={{position:"fixed",inset:0,zIndex:220}} onClick={()=>setDmCtxMenu(null)}>
          <div style={{position:"fixed",left:dmCtxMenu.x,top:dmCtxMenu.y,zIndex:221,
            background:T.bgPanel,border:`1px solid ${T.border}`,
            borderRadius:6,boxShadow:"0 4px 20px #0006",minWidth:160,padding:4}}
            onClick={e=>e.stopPropagation()}>
            {/* Header */}
            <div style={{padding:"6px 12px 4px",borderBottom:`1px solid ${T.borderFaint}`,
              marginBottom:2,display:"flex",alignItems:"center",gap:8}}>
              <Avatar nick={dmCtxMenu.nick} size={20} netId={dmCtxMenu.netId}/>
              <span style={{fontSize:14,fontWeight:600,color:T.textBright}}>{dmCtxMenu.nick}</span>
            </div>
            <CtxItem icon="👤" label="View profile" onClick={()=>{
              openProfile(dmCtxMenu.netId,dmCtxMenu.nick,dmCtxMenu.netId===activeNet?activeMembers?.[dmCtxMenu.nick]:"");
              setDmCtxMenu(null);
            }}/>
            <CtxItem icon={isStarred(dmCtxMenu.netId,dmCtxMenu.nick)?"★":"☆"}
              label={isStarred(dmCtxMenu.netId,dmCtxMenu.nick)?"Unstar":"Star"}
              onClick={()=>{toggleStar(dmCtxMenu.netId,dmCtxMenu.nick);setDmCtxMenu(null);}}/>
            <CtxItem icon="🔔" label={`Notifications: ${LEVEL_LABEL[levelFor(notifPrefs,`${dmCtxMenu.netId}::${dmCtxMenu.nick}`,true,false)]}`}
              onClick={()=>cycleLevel(dmCtxMenu.netId,dmCtxMenu.nick,true)}/>
            <CtxItem icon={isMuted(dmCtxMenu.netId,dmCtxMenu.nick)?"🔔":"🔕"}
              label={isMuted(dmCtxMenu.netId,dmCtxMenu.nick)?"Unmute":"Mute"}
              onClick={()=>{toggleMute(dmCtxMenu.netId,dmCtxMenu.nick);setDmCtxMenu(null);}}/>
            <CtxItem icon="✉" label="Send Message" onClick={()=>{
              openQuery(dmCtxMenu.netId,dmCtxMenu.nick);
              setDmCtxMenu(null);
            }}/>
            <CtxItem icon="ℹ" label="WHOIS" onClick={()=>{
              const c=connections.current[dmCtxMenu.netId];
              if (c) { c.send(`WHOIS ${dmCtxMenu.nick}`); ensureChan(dmCtxMenu.netId,dmCtxMenu.nick); dispatch({type:"SET_ACTIVE_NET",id:dmCtxMenu.netId}); dispatch({type:"SET_ACTIVE_CHAN",netId:dmCtxMenu.netId,chan:dmCtxMenu.nick}); }
              setDmCtxMenu(null);
            }}/>
            <CtxItem icon="🔇" label="Ignore" color={T.textDim} onClick={()=>{
              setIgnoredNicks(prev=>{const n=new Set(prev);n.add(dmCtxMenu.nick);return n;});
              setDmCtxMenu(null);
            }}/>
            <CtxItem icon="🗑" label="Close" color={T.textDim} onClick={()=>{
              if (!monitorUnsupportedRef.current[dmCtxMenu.netId]) connections.current[dmCtxMenu.netId]?.send(`MONITOR - ${dmCtxMenu.nick}`);
              dispatch({type:"CHAN_PART_REMOVE",netId:dmCtxMenu.netId,chan:dmCtxMenu.nick});
              setDmCtxMenu(null);
            }}/>
          </div>
        </div>
      )}

      {/* ── Message nick context menu ── */}
      {msgNickMenu&&(
        <div style={{position:"fixed",inset:0,zIndex:220}} onClick={()=>setMsgNickMenu(null)}>
          <div style={{position:"fixed",left:msgNickMenu.x,top:msgNickMenu.y,zIndex:221,
            background:T.bgPanel,border:`1px solid ${T.border}`,
            borderRadius:6,boxShadow:"0 4px 20px #0006",minWidth:160,padding:4}}
            onClick={e=>e.stopPropagation()}>
            {/* Header */}
            <div style={{padding:"6px 12px 5px",borderBottom:`1px solid ${T.borderFaint}`,
              marginBottom:2,display:"flex",alignItems:"center",gap:8}}>
              <Avatar nick={msgNickMenu.nick} size={22} netId={msgNickMenu.netId}/>
              <span style={{fontSize:15,fontWeight:700,color:T.textBright}}>{msgNickMenu.nick}</span>
            </div>
            <CtxItem icon="👤" label="View profile" onClick={()=>{
              openProfile(msgNickMenu.netId,msgNickMenu.nick,msgNickMenu.netId===activeNet?activeMembers?.[msgNickMenu.nick]:"");
              setMsgNickMenu(null);
            }}/>
            <CtxItem icon="✉" label="Message" onClick={()=>{
              openQuery(msgNickMenu.netId,msgNickMenu.nick);
              setMsgNickMenu(null);
            }}/>
            <CtxItem icon="ℹ" label="WHOIS" onClick={()=>{
              const c=connections.current[msgNickMenu.netId];
              if (c) { c.send(`WHOIS ${msgNickMenu.nick}`); ensureChan(msgNickMenu.netId,msgNickMenu.nick); dispatch({type:"SET_ACTIVE_NET",id:msgNickMenu.netId}); dispatch({type:"SET_ACTIVE_CHAN",netId:msgNickMenu.netId,chan:msgNickMenu.nick}); }
              setMsgNickMenu(null);
            }}/>
            <CtxItem icon="🔇" label="Ignore" color={T.textDim} onClick={()=>{
              setIgnoredNicks(prev=>{const n=new Set(prev);n.add(msgNickMenu.nick);return n;});
              setMsgNickMenu(null);
            }}/>
          </div>
        </div>
      )}
    </>
  );
}
