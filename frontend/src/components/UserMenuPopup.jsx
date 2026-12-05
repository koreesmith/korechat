import { useTheme } from "../theme.jsx";
import { Avatar } from "./Avatar.jsx";

// ─── User context menu popup ──────────────────────────────────────────────────
// myPrefix: my own prefix in this channel ("~","&","@","%","+" or "")
export function UserMenuPopup({ menu, onClose, onSend, onProfile, myPrefix, currentNick }) {
  const T = useTheme();
  const MONO = { fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif" };
  const { nick, pfx, x, y, chan, netId } = menu;

  // Prefix rank: higher = more privileged
  const RANK = { "~":5, "&":4, "@":3, "%":2, "+":1, "":0 };
  const myRank   = RANK[myPrefix] ?? 0;
  const theirRank = RANK[pfx]    ?? 0;

  // What I can do:
  const canSeeOps   = myRank >= 2; // half-op or above sees the section
  const canKick     = myRank >= 2;
  const canVoice    = myRank >= 2; // half-ops can typically give/take voice
  const canHop      = myRank >= 3; // ops can give/take half-op
  const canOp       = myRank >= 3; // ops can give/take op
  const canAdmin    = myRank >= 4; // admins (&) can give/take admin (+a)
  const canOwner    = myRank >= 5; // owners (~) can give/take owner (+q)
  // Granting a mode requires strictly outranking the target
  // Removing a mode only requires being at equal or higher rank
  const canGrant    = myRank > theirRank;
  const canRevoke   = myRank >= theirRank;

  // Target's current modes
  const hasOwner = pfx==="~";
  const hasAdmin = pfx==="&";
  const hasOp    = pfx==="@";
  const hasHop   = pfx==="%";
  const hasVoice = pfx==="+";

  // Keep popup on screen — taller now to accommodate more rows
  const menuW = 220, menuH = 420;
  const left = Math.min(x, window.innerWidth  - menuW - 8);
  const top  = Math.min(y, window.innerHeight - menuH - 8);

  const send = (cmd) => { onSend(netId, cmd); onClose(); };

  const Row = ({ icon, label, sub, onClick, danger, dim }) => (
    <div onClick={dim ? undefined : onClick}
      style={{display:"flex",alignItems:"center",gap:9,padding:"7px 12px",
        cursor:dim?"default":"pointer",borderRadius:4,margin:"1px 4px",
        userSelect:"none",opacity:dim?0.3:1,color:danger?T.red:T.text}}
      onMouseEnter={e=>{ if(!dim) e.currentTarget.style.background=danger?T.redBg:T.border; }}
      onMouseLeave={e=>{ e.currentTarget.style.background="transparent"; }}>
      <span style={{width:16,textAlign:"center",fontSize:14,flexShrink:0}}>{icon}</span>
      <span style={{flex:1,fontSize:14}}>{label}</span>
      {sub&&<span style={{...MONO,fontSize:11,color:T.textFaint}}>{sub}</span>}
    </div>
  );

  const ModeRow = ({ has, label, sub, canDo }) => {
    const active = has;
    // To grant: need canDo privilege AND must outrank target
    // To remove: need canDo privilege AND must be equal or higher rank
    const dim = !canDo || (active ? !canRevoke : !canGrant);
    return (
      <div onClick={dim ? undefined : ()=>send(`/mode ${chan} ${active?"-":"+"}${sub.replace(/[+-]/g,"")} ${nick}`)}
        style={{display:"flex",alignItems:"center",gap:9,padding:"6px 12px",
          cursor:dim?"default":"pointer",borderRadius:4,margin:"1px 4px",
          userSelect:"none",opacity:dim?0.3:1,color:T.text}}
        onMouseEnter={e=>{ if(!dim) e.currentTarget.style.background=T.border; }}
        onMouseLeave={e=>{ e.currentTarget.style.background="transparent"; }}>
        {/* mode badge */}
        <span style={{...MONO,fontSize:12,fontWeight:700,width:26,textAlign:"center",
          borderRadius:3,padding:"1px 3px",flexShrink:0,
          background: active ? T.accentBg3 : T.bgInput,
          color:      active ? T.accent    : T.textFaint,
          border:`1px solid ${active?T.accent:T.borderFaint}`}}>
          {active ? sub.replace("+","") : sub}
        </span>
        <span style={{flex:1,fontSize:14}}>{label}</span>
        <span style={{...MONO,fontSize:11,color:active?T.accent:T.textFaint}}>
          {active?"active":"—"}
        </span>
      </div>
    );
  };

  const Divider = () => <div style={{height:1,background:T.borderFaint,margin:"4px 0"}}/>;

  const PREFIX_LABEL = {"~":"Owner","&":"Admin","@":"Op","%":"Half-op","+":"Voiced"};

  return (
    <div style={{position:"fixed",inset:0,zIndex:300}} onClick={onClose}>
      <div onClick={e=>e.stopPropagation()}
        style={{position:"fixed",left,top,width:menuW,background:T.bgPanel,
          border:`1px solid ${T.border}`,borderRadius:8,padding:"6px 0",
          boxShadow:"0 8px 32px #0006",zIndex:301,minWidth:menuW}}>

        {/* Header */}
        <div style={{padding:"8px 12px 6px",borderBottom:`1px solid ${T.borderFaint}`}}>
          <div style={{display:"flex",alignItems:"center",gap:8}}>
            <Avatar nick={nick} size={26} netId={netId}/>
            <div>
              <div style={{fontWeight:700,fontSize:15,color:T.textBright}}>{nick}</div>
              {pfx
                ? <div style={{...MONO,fontSize:11,color:T.accent}}>{PREFIX_LABEL[pfx]||pfx}</div>
                : <div style={{...MONO,fontSize:11,color:T.textFaint}}>Member</div>
              }
            </div>
          </div>
        </div>

        <div style={{padding:"4px 0"}}>
          {/* Always-available actions */}
          <Row icon="👤" label="View profile"       onClick={onProfile} />
          <Row icon="ℹ" label="User Info (WHOIS)"  onClick={()=>send(`/whois ${nick}`)} />
          <Row icon="✉" label="Send Message"        onClick={()=>send(`/msg ${nick}`)} />

          {/* Mode section — visible to half-op and above, hidden for self */}
          {canSeeOps && nick !== currentNick && (<>
            <Divider/>
            <div style={{...MONO,padding:"4px 12px 2px",fontSize:11,color:T.textFaint,
              textTransform:"uppercase",letterSpacing:"0.08em"}}>Channel Modes</div>

            {canOwner  && <ModeRow has={hasOwner} label="Owner"    sub="+q" canDo={canOwner} />}
            {canAdmin  && <ModeRow has={hasAdmin} label="Admin"    sub="+a" canDo={canAdmin} />}
                          <ModeRow has={hasOp}    label="Op"       sub="+o" canDo={canOp}    />
                          <ModeRow has={hasHop}   label="Half-op"  sub="+h" canDo={canHop}   />
                          <ModeRow has={hasVoice} label="Voice"    sub="+v" canDo={canVoice} />

            <Divider/>

            <Row icon="🔇" label="Kick" danger dim={!canKick||!canRevoke}
              onClick={()=>{
                onClose();
                const reason = window.prompt(`Kick reason for ${nick}:`,"");
                if (reason !== null) onSend(netId, `/kick ${chan} ${nick} ${reason||"Kicked"}`);
              }} />
            <Row icon="🔨" label="Ban (host mask)" danger dim={!canKick||!canRevoke}
              onClick={()=>send(`/mode ${chan} +b ${nick}!*@*`)} />
            <Row icon="🚫" label="Kick & Ban" danger dim={!canKick||!canRevoke}
              onClick={()=>{
                onClose();
                const reason = window.prompt(`Kick+ban reason for ${nick}:`,"");
                if (reason !== null) {
                  onSend(netId, `/mode ${chan} +b ${nick}!*@*`);
                  onSend(netId, `/kick ${chan} ${nick} ${reason||"Banned"}`);
                }
              }} />
          </>)}
        </div>
      </div>
    </div>
  );
}
