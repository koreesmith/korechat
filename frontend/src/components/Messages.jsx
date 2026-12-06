import React, { useContext, useEffect, useRef, useState } from "react";
import { useTheme } from "../theme.jsx";
import { fmtTime, nickColor, renderSystemText, renderText } from "../helpers.jsx";
import { mentionsNick } from "../mentions.js";
import { useMsgSize } from "../prefs.js";
import { Avatar } from "./Avatar.jsx";
import { LinkPreview } from "./LinkPreview.jsx";
import { ActionBar, ReactionChips } from "./MessageActions.jsx";
import { wantsActionTap } from "../touch.js";
import { MsgActionsContext } from "./msgActions.js";
import { quoteText, repliesLabel } from "../threads.js";
import { reminderOptions, useSaved } from "../saved.js";
import { ImageModal, LinkSafetyModal } from "./Overlays.jsx";

// ─── Message row ──────────────────────────────────────────────────────────────
// DaySeparator: horizontal rule with date label between messages from different days
export function DaySeparator({ label }) {
  const T=useTheme();
  return (
    <div style={{display:"flex",alignItems:"center",gap:10,padding:"10px 16px 6px",userSelect:"none"}}>
      <div style={{flex:1,height:1,background:T.border}}/>
      <span style={{fontSize:12,color:T.textDim,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",
        fontWeight:600,letterSpacing:"0.05em",whiteSpace:"nowrap"}}>{label}</span>
      <div style={{flex:1,height:1,background:T.border}}/>
    </div>
  );
}

// MembershipGroup: collapsible block for consecutive join/part/quit/kick/mode events.
// Always collapsed by default — click anywhere on the summary row to expand.
export function MembershipGroup({ msgs }) {
  const T=useTheme();
  const [open, setOpen] = useState(false);
  if (msgs.length === 0) return null;

  // Single event: show inline, no toggle needed.
  if (msgs.length === 1) {
    return (
      <div style={{padding:"1px 16px 1px 58px",userSelect:"text"}}>
        <span style={{fontSize:13,color:T.textDim,fontStyle:"italic",
          fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>{msgs[0].text}</span>
        {msgs[0].time&&<span style={{fontSize:11,color:T.textDim,marginLeft:6,
          fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>{fmtTime(msgs[0].time)}</span>}
      </div>
    );
  }

  // Build human-readable summary counts.
  let joined=0, left=0, kicked=0, modes=0;
  for (const m of msgs) {
    const t = m.text||"";
    if (t.includes("kicked"))                                      kicked++;
    else if (t.startsWith("→") || t.includes("joined"))           joined++;
    else if (t.startsWith("←") || t.startsWith("✕") ||
             t.includes("left") || t.includes("quit"))            left++;
    else if (t.includes("mode"))                                   modes++;
  }
  const parts=[];
  if (joined) parts.push(`${joined} joined`);
  if (left)   parts.push(`${left} left`);
  if (kicked) parts.push(`${kicked} kicked`);
  if (modes)  parts.push(`${modes} mode${modes>1?"s":""} set`);
  if (!parts.length) parts.push(`${msgs.length} events`);
  const label = parts.join(", ");

  return (
    <div style={{padding:"0 16px 0 58px",userSelect:"none"}}>
      {/* Summary row — arrow stays at right whether open or closed */}
      <div onClick={()=>setOpen(o=>!o)}
        style={{display:"flex",alignItems:"center",gap:6,cursor:"pointer",padding:"1px 0"}}
        onMouseEnter={e=>e.currentTarget.style.opacity="1"}
        onMouseLeave={e=>e.currentTarget.style.opacity="0.85"}>
        <span style={{fontSize:12,color:T.textDim,fontStyle:"italic",
          fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>{label}</span>
        {msgs[msgs.length-1].time&&<span style={{fontSize:11,color:T.textDim,
          fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",opacity:0.7}}>{fmtTime(msgs[msgs.length-1].time)}</span>}
        <span style={{fontSize:11,color:T.textDim,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",
          opacity:0.7}}>{open?"▼":"▶"}</span>
      </div>
      {/* Expanded detail */}
      {open&&(
        <div style={{borderLeft:`2px solid ${T.borderFaint}`,paddingLeft:8,margin:"2px 0"}}>
          {msgs.map((m,i)=>(
            <div key={i} style={{display:"flex",alignItems:"baseline",gap:8,padding:"1px 0"}}>
              <span style={{fontSize:13,color:T.textDim,fontStyle:"italic",
                fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",userSelect:"text"}}>{m.text}</span>
              {m.time&&<span style={{fontSize:11,color:T.textDim,
                fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>{fmtTime(m.time)}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function copyFallback(text) {
  const el = document.createElement("textarea");
  el.value = text;
  el.style.position = "fixed";
  el.style.opacity = "0";
  document.body.appendChild(el);
  el.select();
  document.execCommand("copy");
  document.body.removeChild(el);
}

// ─── SnippetBlock ─────────────────────────────────────────────────────────────
// Renders a code snippet fetched from /snippets/{id} with a copy button.
export function SnippetBlock({ url, lang }) {
  const T = useTheme();
  const [code, setCode] = useState(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    fetch(url, { credentials:"include" })
      .then(r => r.ok ? r.text() : null)
      .then(text => setCode(text ?? ""))
      .catch(() => setCode(""));
  }, [url]);

  const copy = () => {
    if (code == null) return;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(code).catch(() => copyFallback(code));
    } else {
      copyFallback(code);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const label = lang || "code";
  return (
    <div style={{marginTop:6,borderRadius:6,overflow:"hidden",border:`1px solid ${T.border}`,maxWidth:560}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",
        padding:"3px 10px",background:T.bgPanel,borderBottom:`1px solid ${T.border}`}}>
        <span style={{fontSize:12,color:T.textFaint,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>{label}</span>
        <button onClick={copy} style={{background:"none",border:"none",cursor:"pointer",
          fontSize:12,color:copied?T.green:T.textDim,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",padding:"1px 4px"}}>
          {copied ? "copied!" : "copy"}
        </button>
      </div>
      {code === null
        ? <div style={{padding:"10px 14px",fontSize:13,color:T.textFaint,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>Loading…</div>
        : <pre style={{margin:0,padding:"10px 14px",overflowX:"auto",background:T.bg,
            fontSize:14,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",color:T.text,lineHeight:1.5,
            maxHeight:320,overflowY:"auto"}}><code>{code}</code></pre>
      }
    </div>
  );
}

// Short clock time for the gutter of continuation lines, e.g. "8:56".
const shortTime = iso => {
  try { return new Date(iso).toLocaleTimeString([], { hour:"numeric", minute:"2-digit", hour12:false }); }
  catch { return ""; }
};

export function MsgRow({ msg, prev, myNick, onNickClick, onImgLoad, highlight, netId }) {
  const T=useTheme();
  const size=useMsgSize();
  const [hov, setHov] = useState(false);
  const [pendingLink, setPendingLink] = useState(null);
  const [imgModal, setImgModal] = useState(null);
  const [tapped, setTapped] = useState(false); // touch screens have no hover
  const rowRef = useRef(null);
  // The bar can cover its own message on a phone, so a tap anywhere else puts it away.
  useEffect(() => {
    if (!tapped) return;
    const away = e => { if (rowRef.current && !rowRef.current.contains(e.target)) setTapped(false); };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [tapped]);
  const actions = useContext(MsgActionsContext);
  const [editing, setEditing] = useState(null);   // text being edited, or null
  const [confirmDel, setConfirmDel] = useState(false);
  const [remindMenu, setRemindMenu] = useState(false);
  useSaved(); // keeps the bookmark in step with the saved list
  if (msg.type==="system") return (
    <div data-mid={msg.id} style={{padding:"2px 16px 2px 58px",userSelect:"text",background:highlight?T.accentBg:"transparent"}}>
      <span style={{fontSize:size-2,color:T.textDim,fontStyle:"italic",fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",whiteSpace:"pre-wrap"}}>{renderSystemText(msg.text)}</span>
      {msg.time&&<span style={{fontSize:size-4,color:T.textDim,marginLeft:6,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",verticalAlign:"top"}}>{fmtTime(msg.time)}</span>}
    </div>
  );
  const cont=prev?.type==="message"&&prev.nick===msg.nick&&(new Date(msg.time)-new Date(prev.time))<300000;
  // Anyone addressing you by nick, not only the literal "@nick" form.
  const mentioned=msg.nick!==myNick&&mentionsNick(msg.text,myNick);
  return (
    <React.Fragment>
      <div ref={rowRef} data-mid={msg.id} style={{position:"relative",display:"flex",gap:12,padding:cont?"2px 16px":"8px 16px 3px",
        background:highlight?T.accentBg:mentioned?(hov?T.mentionBg2:T.mentionBg):hov?T.msgHover:"transparent",
        transition:"background 0.6s",
        borderLeft:highlight?`3px solid ${T.accent}`:mentioned?`3px solid ${T.mentionBdr}`:"3px solid transparent"}}
        onMouseEnter={()=>{ if (!window.matchMedia?.("(hover: none)").matches) setHov(true); }} onMouseLeave={()=>setHov(false)}
        onClick={e=>{ if (actions && msg.msgid && window.matchMedia?.("(hover: none)").matches && wantsActionTap(e.target, window.getSelection?.()?.toString())) setTapped(t=>!t); }}>
        {actions&&msg.msgid&&!msg.deleted&&editing===null&&(hov||tapped)&&(
          <ActionBar onReact={emoji=>{ actions.react(msg, emoji); setTapped(false); }}>
            {!msg.deleted&&actions.canEdit(msg)&&(
              <button title="Edit" aria-label="Edit" onClick={()=>{ setEditing(msg.text); setTapped(false); }}
                style={{background:"transparent",border:"none",cursor:"pointer",fontSize:15,lineHeight:1,padding:"4px 6px",borderRadius:4,color:T.textDim}}>✎</button>
            )}
            {!msg.deleted&&actions.canDelete(msg)&&(
              <button title="Delete" aria-label="Delete" onClick={()=>{ setConfirmDel(true); setTapped(false); }}
                style={{background:"transparent",border:"none",cursor:"pointer",fontSize:15,lineHeight:1,padding:"4px 6px",borderRadius:4,color:T.textDim}}>🗑</button>
            )}
            <button title={actions.isSaved(msg)?"Remove from saved":"Save for later"} aria-label={actions.isSaved(msg)?"Remove from saved":"Save for later"}
              onClick={()=>{ actions.toggleSave(msg); setTapped(false); }}
              style={{background:"transparent",border:"none",cursor:"pointer",fontSize:15,lineHeight:1,padding:"4px 6px",borderRadius:4,color:actions.isSaved(msg)?T.accent:T.textDim}}>{actions.isSaved(msg)?"★":"☆"}</button>
            <span style={{position:"relative"}}>
              <button title="Remind me" aria-label="Remind me" onClick={()=>setRemindMenu(o=>!o)}
                style={{background:"transparent",border:"none",cursor:"pointer",fontSize:15,lineHeight:1,padding:"4px 6px",borderRadius:4,color:T.textDim}}>⏰</button>
              {remindMenu&&(
                <div role="menu" style={{position:"absolute",right:0,top:"100%",marginTop:4,background:T.bgPanel,border:`1px solid ${T.border}`,borderRadius:6,
                  padding:4,minWidth:160,zIndex:20,boxShadow:"0 4px 14px #0006"}}>
                  {reminderOptions().map(o=>(
                    <button key={o.label} role="menuitem" onClick={()=>{ actions.remind(msg,o.at); setRemindMenu(false); setTapped(false); }}
                      style={{display:"block",width:"100%",textAlign:"left",background:"transparent",border:"none",color:T.text,cursor:"pointer",padding:"6px 10px",fontSize:13,borderRadius:4}}>{o.label}</button>
                  ))}
                </div>
              )}
            </span>
            <button title="Reply" aria-label="Reply" onClick={()=>{ actions.reply(msg); setTapped(false); }}
              style={{background:"transparent",border:"none",cursor:"pointer",fontSize:16,lineHeight:1,padding:"4px 6px",borderRadius:4,color:T.textDim}}>↩</button>
          </ActionBar>
        )}
        <div style={{width:32,flexShrink:0,paddingTop:cont?0:2,cursor:msg.nick?"pointer":"default",
            textAlign:"right"}}
          onClick={e=>{if(msg.nick&&onNickClick){e.stopPropagation();onNickClick(msg.nick,e);}}}>
          {!cont&&<Avatar nick={msg.nick} size={32} netId={netId}/>}
          {cont&&hov&&(
            <span title={fmtTime(msg.time)}
              style={{fontSize:Math.max(10,size-6),color:T.textDim,lineHeight:`${Math.round(size*1.6)}px`,
                fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",whiteSpace:"nowrap"}}>{shortTime(msg.time)}</span>
          )}
        </div>
        <div style={{flex:1,minWidth:0,userSelect:"text"}}>
          {!cont&&(
            <div style={{display:"flex",alignItems:"baseline",gap:8,marginBottom:2}}>
              <span style={{fontWeight:700,fontSize:size-1,color:nickColor(msg.nick),fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",
                cursor:"pointer"}}
                onClick={e=>{if(onNickClick){e.stopPropagation();onNickClick(msg.nick,e);}}}
                onContextMenu={e=>{if(onNickClick){e.preventDefault();onNickClick(msg.nick,e);}}}
              >{msg.nick}</span>
              <span style={{fontSize:size-4,color:T.textDim,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>{fmtTime(msg.time)}</span>
            </div>
          )}
          {msg.replyTo&&(()=>{
            const parent=actions?.findMessage(msg.replyTo);
            return (
              <button onClick={()=>actions?.jumpTo(msg.replyTo)} disabled={!actions} data-testid="reply-quote"
                style={{display:"block",maxWidth:"100%",textAlign:"left",background:"transparent",border:"none",
                  borderLeft:`3px solid ${T.border}`,padding:"1px 0 1px 8px",marginBottom:3,cursor:actions?"pointer":"default",
                  fontSize:size-2,color:T.textDim,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                {parent
                  ? <><b style={{color:nickColor(parent.nick)}}>{parent.nick}</b> {quoteText(parent.text)}</>
                  : <i>Replying to an earlier message</i>}
              </button>
            );
          })()}
          {msg.deleted?(
            <div style={{fontSize:size-1,color:T.textFaint,fontStyle:"italic"}}>This message was deleted.</div>
          ):editing!==null?(
            <div>
              <textarea value={editing} autoFocus rows={2} aria-label="Edit message"
                onChange={e=>setEditing(e.target.value)}
                onKeyDown={e=>{
                  if (e.key==="Escape") setEditing(null);
                  else if (e.key==="Enter"&&!e.shiftKey) { e.preventDefault(); if (editing.trim()&&editing!==msg.text) actions.edit(msg,editing); setEditing(null); }
                }}
                style={{width:"100%",boxSizing:"border-box",background:T.bgInput,color:T.text,border:`1px solid ${T.accentDim}`,borderRadius:6,padding:"6px 8px",fontSize:size,fontFamily:"inherit",resize:"vertical"}}/>
              <div style={{fontSize:12,color:T.textFaint,marginTop:3}}>
                Enter to save, Escape to cancel. Others on servers without editing will see a new message.
              </div>
            </div>
          ):(
            <div style={{fontSize:size,color:T.text,lineHeight:1.6,wordBreak:"break-word"}}>
              {renderText(msg.text,myNick,T,setPendingLink,onImgLoad,setImgModal)}
              {msg.edited&&<span title="This message was edited" style={{fontSize:size-4,color:T.textFaint,marginLeft:6}}>(edited)</span>}
            </div>
          )}
          {confirmDel&&(
            <div style={{display:"flex",alignItems:"center",gap:8,marginTop:4,fontSize:13,color:T.textDim}}>
              <span>Delete this message for everyone?</span>
              <button onClick={()=>{ actions.remove(msg); setConfirmDel(false); }}
                style={{background:T.red||"#c33",border:"none",color:"#fff",borderRadius:4,padding:"3px 10px",cursor:"pointer",fontSize:13}}>Delete</button>
              <button onClick={()=>setConfirmDel(false)}
                style={{background:"none",border:`1px solid ${T.border}`,color:T.textDim,borderRadius:4,padding:"3px 10px",cursor:"pointer",fontSize:13}}>Cancel</button>
            </div>
          )}
          {msg.type!=="system"&&<LinkPreview text={msg.text} onImgLoad={onImgLoad}/>}
          {actions&&msg.msgid&&actions.replyCount(msg.msgid)>0&&(
            <button onClick={()=>actions.openThread(msg)} data-testid="thread-link"
              style={{background:"transparent",border:"none",color:T.accent,cursor:"pointer",fontSize:size-2,padding:"2px 0",display:"block"}}>
              {repliesLabel(actions.replyCount(msg.msgid))}
            </button>
          )}
          {msg.msgid&&<ReactionChips netId={netId} msgid={msg.msgid} myNick={myNick} onToggle={actions?emoji=>actions.react(msg,emoji):undefined}/>}
        </div>
      </div>
      {pendingLink&&<LinkSafetyModal url={pendingLink} T={T}
        onConfirm={()=>{window.open(pendingLink,"_blank","noopener,noreferrer");setPendingLink(null);}}
        onCancel={()=>setPendingLink(null)}/>}
      {imgModal&&<ImageModal url={imgModal} onClose={()=>setImgModal(null)}/>}
    </React.Fragment>
  );
}
