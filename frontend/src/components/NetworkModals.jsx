import { useState } from "react";
import { useTheme } from "../theme.jsx";
import { API } from "../api.js";

// ─── Network Settings Modal ───────────────────────────────────────────────────
// Shared TLS and SASL fields for the add and edit network forms.
// hasCert says a client certificate is already stored (the key is never sent
// back to the browser, so an empty box means "keep what is stored").
export function AuthFields({ form, set, setForm, IS, LS, T, hasCert, onEnter }) {
  const mech = form.sasl_mechanism;
  const needsLogin = mech === "PLAIN" || mech === "SCRAM-SHA-256";
  const check = (k, label, hint) => (
    <label style={{display:"flex",alignItems:"flex-start",gap:8,fontSize:14,color:T.text,cursor:"pointer",
      fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>
      <input type="checkbox" checked={!!form[k]} onChange={e=>setForm(f=>({...f,[k]:e.target.checked}))}
        style={{marginTop:3}} />
      <span>{label}{hint&&<span style={{display:"block",fontSize:12,color:T.textFaint}}>{hint}</span>}</span>
    </label>
  );
  const TA = { ...IS, fontFamily:"monospace", fontSize:12, minHeight:70, resize:"vertical" };
  return (<>
    <div style={{gridColumn:"1/-1",borderTop:`1px solid ${T.borderFaint}`,paddingTop:12,marginTop:2}}>
      <div style={{...LS,marginBottom:8}}>SASL Authentication <span style={{opacity:0.6}}>(optional)</span></div>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12}}>
        <div style={{gridColumn:"1/-1"}}>
          <label style={LS}>Mechanism</label>
          <select value={mech} onChange={set("sasl_mechanism")} style={{...IS,cursor:"pointer"}}>
            <option value="">Disabled</option>
            <option value="PLAIN">PLAIN</option>
            <option value="SCRAM-SHA-256">SCRAM-SHA-256</option>
            <option value="EXTERNAL">EXTERNAL (client certificate)</option>
          </select>
        </div>
        {needsLogin&&(<>
          <div>
            <label style={LS}>SASL Username</label>
            <input value={form.sasl_username} onChange={set("sasl_username")}
              placeholder="account name" style={IS} />
          </div>
          <div>
            <label style={LS}>SASL Password</label>
            <input value={form.sasl_password} onChange={set("sasl_password")}
              type="password" style={IS} onKeyDown={e=>e.key==="Enter"&&onEnter&&onEnter()} />
          </div>
        </>)}
        {mech==="EXTERNAL"&&(
          <div style={{gridColumn:"1/-1",fontSize:13,color:T.textDim,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>
            The server identifies you by the client certificate below. TLS must be on.
          </div>
        )}
        {mech&&(
          <div style={{gridColumn:"1/-1"}}>
            {check("require_sasl","Require SASL","If login fails, disconnect and retry instead of staying connected without logging in.")}
          </div>
        )}
      </div>
    </div>
    <div style={{gridColumn:"1/-1",borderTop:`1px solid ${T.borderFaint}`,paddingTop:12,marginTop:2}}>
      <div style={{...LS,marginBottom:8}}>TLS <span style={{opacity:0.6}}>(optional)</span></div>
      <div style={{display:"grid",gap:12}}>
        {check("tls_insecure","Accept invalid certificate","For servers with a self-signed certificate. The connection is encrypted but the server is not verified.")}
        <div>
          <label style={LS}>Client certificate (PEM){hasCert&&!form.clear_client_cert&&<span style={{opacity:0.6,textTransform:"none",marginLeft:6}}>stored; paste a new pair to replace it</span>}</label>
          <textarea value={form.client_cert} onChange={set("client_cert")} spellCheck={false}
            placeholder="-----BEGIN CERTIFICATE-----" style={TA} />
        </div>
        <div>
          <label style={LS}>Client private key (PEM)</label>
          <textarea value={form.client_key} onChange={set("client_key")} spellCheck={false}
            placeholder="-----BEGIN PRIVATE KEY-----" style={TA} />
        </div>
        {hasCert&&check("clear_client_cert","Remove the stored client certificate")}
      </div>
    </div>
  </>);
}

export function NetworkSettingsModal({ net, onClose, onSaved, onDelete }) {
  const T = useTheme();
  const MONO = { fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif" };
  const [form, setForm] = useState({
    name:           net.name       || "",
    host:           net.host       || "",
    port:           String(net.port || 6667),
    tls:            net.tls        || false,
    nick:           net.nick       || "",
    alt_nick:       net.alt_nick   || "",
    username:       net.username   || "",
    realname:       net.realname   || "",
    password:       net.password   || "",
    auto_join:      (net.auto_join||[]).join(", "),
    sasl_mechanism: net.sasl_mechanism || "",
    sasl_username:  net.sasl_username  || "",
    sasl_password:  net.sasl_password  || "",
    require_sasl:   net.require_sasl   || false,
    tls_insecure:   net.tls_insecure   || false,
    client_cert:    "",
    client_key:     "",
    clear_client_cert: false,
    on_connect:     net.on_connect  || [],  // array of raw IRC commands
  });
  const [newCmd, setNewCmd] = useState("");
  const [saving, setSaving]   = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [err, setErr]         = useState("");

  const set = k => e => setForm(f => ({...f, [k]: e.target.value}));

  const IS = { width:"100%", padding:"8px 10px", borderRadius:5, fontSize:14,
    background:T.bgPanel, border:`1px solid ${T.border}`, color:T.text,
    fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif", outline:"none", boxSizing:"border-box" };
  const LS = { display:"block", fontSize:12, color:T.textDim, marginBottom:4,
    fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif", textTransform:"uppercase", letterSpacing:"0.05em" };

  const save = async () => {
    setErr(""); setSaving(true);
    try {
      const body = {
        name:           form.name.trim(),
        host:           form.host.trim(),
        port:           parseInt(form.port)||6667,
        tls:            form.tls,
        nick:           form.nick.trim(),
        alt_nick:       form.alt_nick.trim() || form.nick.trim()+"_",
        username:       form.username.trim() || form.nick.trim(),
        realname:       form.realname.trim() || form.nick.trim(),
        password:       form.password,
        auto_join:      form.auto_join ? form.auto_join.split(",").map(s=>s.trim()).filter(Boolean) : [],
        on_connect:     form.on_connect,
        sasl_mechanism: form.sasl_mechanism,
        sasl_username:  form.sasl_username.trim(),
        sasl_password:  form.sasl_password,
        require_sasl:   !!form.sasl_mechanism && form.require_sasl,
        tls_insecure:   form.tls_insecure,
        ...(form.client_cert.trim() ? { client_cert: form.client_cert.trim()+"\n", client_key: form.client_key.trim()+"\n" } : {}),
        clear_client_cert: form.clear_client_cert,
      };
      const updated = await API.updateNetwork(net.id, body);
      if (updated.error) { setErr(updated.error); return; }
      onSaved(updated);
    } catch(e) { setErr(String(e)); }
    finally { setSaving(false); }
  };

  const del = async () => {
    if (!confirm(`Delete "${net.name}"? This will disconnect and remove it permanently.`)) return;
    setDeleting(true);
    try { await API.deleteNetwork(net.id); onDelete(net.id); }
    catch(e) { setErr(String(e)); setDeleting(false); }
  };

  const overlay = { position:"fixed",inset:0,background:"#00000088",zIndex:200,
    display:"flex",alignItems:"center",justifyContent:"center" };
  const box = { background:T.bgPanel,border:`1px solid ${T.border}`,borderRadius:10,
    width:520,maxHeight:"88vh",overflowY:"auto",padding:24,boxShadow:"0 8px 40px #0008" };

  return (
    <div style={overlay} onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div style={box}>
        <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:20}}>
          <span style={{...MONO,fontWeight:700,fontSize:16,color:T.textBright}}>
            ⚙ {net.name} — Settings
          </span>
          <button onClick={onClose} style={{background:"none",border:"none",color:T.textDim,
            fontSize:19,cursor:"pointer",padding:"0 4px",lineHeight:1}}>✕</button>
        </div>

        {err&&<div style={{background:T.redBg,border:`1px solid ${T.redBorder}`,borderRadius:5,
          padding:"8px 12px",color:T.red,fontSize:13,marginBottom:14,...MONO}}>{err}</div>}

        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12}}>
          {/* Name */}
          <div style={{gridColumn:"1/-1"}}>
            <label style={LS}>Network Name</label>
            <input value={form.name} onChange={set("name")} style={IS} />
          </div>

          {/* Host + Port/TLS */}
          <div>
            <label style={LS}>Server Host</label>
            <input value={form.host} onChange={set("host")} style={IS} />
          </div>
          <div style={{display:"flex",gap:8,alignItems:"flex-end"}}>
            <div style={{flex:1}}>
              <label style={LS}>Port</label>
              <input value={form.port} onChange={set("port")} type="number" style={IS} />
            </div>
            <div>
              <label style={LS}>TLS</label>
              <button onClick={()=>setForm(f=>({...f,tls:!f.tls,port:!f.tls?"6697":f.port==="6697"?"6667":f.port}))}
                style={{...IS,width:"auto",padding:"8px 14px",cursor:"pointer",
                  background:form.tls?T.greenBg:T.bg,
                  border:`1px solid ${form.tls?T.green:T.border}`,
                  color:form.tls?T.green:T.textDim,fontWeight:form.tls?700:400}}>
                {form.tls?"🔒 ON":"🔓 OFF"}
              </button>
            </div>
          </div>

          {/* Identity */}
          <div>
            <label style={LS}>Nickname</label>
            <input value={form.nick} onChange={set("nick")} style={IS} />
          </div>
          <div>
            <label style={LS}>Alt Nickname</label>
            <input value={form.alt_nick} onChange={set("alt_nick")} style={IS} />
          </div>
          <div>
            <label style={LS}>Username</label>
            <input value={form.username} onChange={set("username")} style={IS} />
          </div>
          <div>
            <label style={LS}>Real Name</label>
            <input value={form.realname} onChange={set("realname")} style={IS} />
          </div>

          {/* Server password */}
          <div style={{gridColumn:"1/-1"}}>
            <label style={LS}>Server Password <span style={{opacity:0.6}}>(optional)</span></label>
            <input value={form.password} onChange={set("password")} type="password"
              placeholder="Leave blank if not required" style={IS} />
          </div>

          {/* Auto-join */}
          <div style={{gridColumn:"1/-1"}}>
            <label style={LS}>Auto-join Channels <span style={{opacity:0.6}}>(comma separated)</span></label>
            <input value={form.auto_join} onChange={set("auto_join")}
              placeholder="#linux, #python, #chat" style={IS} />
          </div>

          <AuthFields form={form} set={set} setForm={setForm} IS={IS} LS={LS} T={T} hasCert={!!net.has_client_cert} />

          {/* Perform / on-connect commands */}
          <div style={{gridColumn:"1/-1",borderTop:`1px solid ${T.borderFaint}`,paddingTop:12,marginTop:2}}>
            <div style={{...LS,marginBottom:4}}>
              On-Connect Commands
              <span style={{opacity:0.6,textTransform:"none",letterSpacing:0,marginLeft:6,fontSize:12}}>
                (executed after connecting, before auto-join)
              </span>
            </div>
            <div style={{fontSize:12,color:T.textFaint,marginBottom:8,...MONO}}>
              Examples:&nbsp;
              <span style={{color:T.textDim}}>/msg NickServ IDENTIFY mypass</span>
              &nbsp;·&nbsp;<span style={{color:T.textDim}}>/oper admin secret</span>
              &nbsp;·&nbsp;<span style={{color:T.textDim}}>/mode +x</span>
              &nbsp;·&nbsp;<span style={{color:T.textDim}}>/umode +i</span>
            </div>
            {/* Existing commands list */}
            {form.on_connect.length > 0 && (
              <div style={{marginBottom:8,display:"flex",flexDirection:"column",gap:4}}>
                {form.on_connect.map((cmd,i) => (
                  <div key={i} style={{display:"flex",gap:6,alignItems:"center"}}>
                    <span style={{...MONO,fontSize:12,color:T.textFaint,minWidth:18,textAlign:"right",userSelect:"none"}}>
                      {i+1}.
                    </span>
                    <div style={{flex:1,background:T.bg,border:`1px solid ${T.border}`,borderRadius:4,
                      padding:"5px 8px",...MONO,fontSize:13,color:T.text,overflow:"hidden",
                      textOverflow:"ellipsis",whiteSpace:"nowrap"}}
                      title={cmd}>
                      {cmd}
                    </div>
                    <button
                      onClick={()=>setForm(f=>({...f,on_connect:f.on_connect.filter((_,j)=>j!==i)}))}
                      style={{background:"none",border:`1px solid ${T.border}`,borderRadius:4,
                        color:T.textDim,cursor:"pointer",padding:"4px 7px",fontSize:13,
                        lineHeight:1,flexShrink:0}}
                      title="Remove">✕</button>
                    <button
                      onClick={()=>{if(i>0){const a=[...form.on_connect];[a[i-1],a[i]]=[a[i],a[i-1]];setForm(f=>({...f,on_connect:a}));}}}
                      disabled={i===0}
                      style={{background:"none",border:`1px solid ${T.border}`,borderRadius:4,
                        color:i===0?T.textGhost:T.textDim,cursor:i===0?"default":"pointer",
                        padding:"4px 7px",fontSize:12,lineHeight:1,flexShrink:0}}
                      title="Move up">↑</button>
                    <button
                      onClick={()=>{if(i<form.on_connect.length-1){const a=[...form.on_connect];[a[i],a[i+1]]=[a[i+1],a[i]];setForm(f=>({...f,on_connect:a}));}}}
                      disabled={i===form.on_connect.length-1}
                      style={{background:"none",border:`1px solid ${T.border}`,borderRadius:4,
                        color:i===form.on_connect.length-1?T.textGhost:T.textDim,
                        cursor:i===form.on_connect.length-1?"default":"pointer",
                        padding:"4px 7px",fontSize:12,lineHeight:1,flexShrink:0}}
                      title="Move down">↓</button>
                  </div>
                ))}
              </div>
            )}
            {/* Add new command */}
            <div style={{display:"flex",gap:6}}>
              <input
                value={newCmd}
                onChange={e=>setNewCmd(e.target.value)}
                onKeyDown={e=>{
                  if(e.key==="Enter"&&newCmd.trim()){
                    setForm(f=>({...f,on_connect:[...f.on_connect,newCmd.trim()]}));
                    setNewCmd("");
                  }
                }}
                placeholder="/msg NickServ IDENTIFY password"
                style={{...IS,flex:1,...MONO,fontSize:13}}
              />
              <button
                onClick={()=>{
                  if(newCmd.trim()){
                    setForm(f=>({...f,on_connect:[...f.on_connect,newCmd.trim()]}));
                    setNewCmd("");
                  }
                }}
                style={{...MONO,padding:"8px 14px",borderRadius:5,fontSize:13,cursor:"pointer",
                  background:T.accentBg2,border:`1px solid ${T.accent}`,color:T.accent,
                  flexShrink:0,whiteSpace:"nowrap"}}>
                + Add
              </button>
            </div>
          </div>
        </div>

        {/* Actions */}
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginTop:20,gap:10}}>
          <button onClick={del} disabled={deleting}
            style={{...MONO,padding:"8px 14px",borderRadius:5,fontSize:13,cursor:"pointer",
              background:T.redBg,border:`1px solid ${T.redBorder}`,color:T.red,opacity:deleting?0.5:1}}>
            {deleting?"Deleting…":"Delete Network"}
          </button>
          <div style={{display:"flex",gap:8}}>
            <button onClick={onClose}
              style={{...MONO,padding:"8px 16px",borderRadius:5,fontSize:13,cursor:"pointer",
                background:"transparent",border:`1px solid ${T.border}`,color:T.textDim}}>
              Cancel
            </button>
            <button onClick={save} disabled={saving}
              style={{...MONO,padding:"8px 20px",borderRadius:5,fontSize:13,cursor:"pointer",
                background:T.accentBg2,border:`1px solid ${T.accent}`,color:T.accent,
                fontWeight:700,opacity:saving?0.6:1}}>
              {saving?"Saving…":"Save Changes"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Add Network Modal ────────────────────────────────────────────────────────
export const PRESETS = [
  { label:"Ameth",       host:"irc.ameth.org",      port:6697, tls:true  },
  { label:"Libera.Chat", host:"irc.libera.chat",    port:6697, tls:true  },
  { label:"OFTC",        host:"irc.oftc.net",       port:6697, tls:true  },
  { label:"EFnet",       host:"irc.efnet.org",      port:6667, tls:false },
  { label:"Undernet",    host:"irc.undernet.org",   port:6667, tls:false },
  { label:"DALnet",      host:"irc.dal.net",        port:6697, tls:true  },
  { label:"QuakeNet",    host:"irc.quakenet.org",   port:6667, tls:false },
  { label:"Custom",      host:"",                   port:6667, tls:false },
];
export const BLANK = { name:"", host:"", port:"6667", tls:false, nick:"", alt_nick:"", username:"", realname:"", password:"", auto_join:"", sasl_mechanism:"", sasl_username:"", sasl_password:"", require_sasl:false, tls_insecure:false, client_cert:"", client_key:"" };

export function AddNetworkModal({ onClose, onAdded }) {
  const [form, setForm] = useState(BLANK);
  const [err, setErr]   = useState("");
  const [busy, setBusy] = useState(false);
  const set = k => e => setForm(f => ({...f, [k]:e.target.value}));

  const applyPreset = p => setForm(f => ({
    ...f,
    name: f.name || (p.label!=="Custom" ? p.label : ""),
    host: p.host,
    port: String(p.port),
    tls:  p.tls ?? false,
  }));

  const submit = async () => {
    setErr("");
    if (!form.name.trim()) { setErr("Network name is required."); return; }
    if (!form.host.trim()) { setErr("Server host is required."); return; }
    if (!form.nick.trim()) { setErr("Nickname is required."); return; }
    setBusy(true);
    try {
      const body = {
        name:           form.name.trim(),
        host:           form.host.trim(),
        port:           parseInt(form.port)||6667,
        tls:            form.tls,
        nick:           form.nick.trim(),
        alt_nick:       form.alt_nick.trim() || form.nick.trim()+"_",
        username:       form.username.trim() || form.nick.trim(),
        realname:       form.realname.trim() || form.nick.trim(),
        password:       form.password,
        auto_join:      form.auto_join ? form.auto_join.split(",").map(s=>s.trim()).filter(Boolean) : [],
        sasl_mechanism: form.sasl_mechanism,
        sasl_username:  form.sasl_username.trim(),
        sasl_password:  form.sasl_password,
        require_sasl:   !!form.sasl_mechanism && form.require_sasl,
        tls_insecure:   form.tls_insecure,
        ...(form.client_cert.trim() ? { client_cert: form.client_cert.trim()+"\n", client_key: form.client_key.trim()+"\n" } : {}),
      };
      const result = await API.createNetwork(body);
      if (result?.error) { setErr(result.error); return; }
      if (!result?.id)   { setErr("Unexpected response from server. Check backend logs."); return; }
      onAdded(result);
    } catch(e) {
      setErr("Could not reach server: "+e.message);
    } finally {
      setBusy(false);
    }
  };

  const T=useTheme();
  const IS = {background:T.bg,border:`1px solid ${T.border}`,borderRadius:6,
    color:T.text,padding:"9px 12px",fontSize:15,outline:"none",
    width:"100%",boxSizing:"border-box",fontFamily:"inherit"};
  const LS = {fontSize:12,color:T.textMono,display:"block",marginBottom:5,
    fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",textTransform:"uppercase",letterSpacing:"0.07em"};

  return (
    <div style={{position:"fixed",inset:0,background:"#000000cc",zIndex:300,
      display:"flex",alignItems:"center",justifyContent:"center"}}
      onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div style={{background:T.bgPanel,border:`1px solid ${T.accentDim}`,borderRadius:12,width:500,
        maxHeight:"92vh",display:"flex",flexDirection:"column",boxShadow:"0 32px 96px #000e"}}>

        <div style={{padding:"18px 20px 14px",borderBottom:`1px solid ${T.borderFaint}`,
          display:"flex",alignItems:"center",justifyContent:"space-between"}}>
          <span style={{fontSize:16,fontWeight:800,color:T.textBright,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>Add IRC Network</span>
          <button onClick={onClose} style={{background:"none",border:"none",color:T.textFaint,fontSize:23,cursor:"pointer"}}>×</button>
        </div>

        <div style={{flex:1,overflowY:"auto",padding:"16px 20px"}}>
          <div style={{marginBottom:14}}>
            <div style={LS}>Quick Select</div>
            <div style={{display:"flex",flexWrap:"wrap",gap:6}}>
              {PRESETS.map(p=>(
                <button key={p.label} onClick={()=>applyPreset(p)}
                  style={{background:form.host===p.host&&p.host?T.accentBg:T.border,
                    border:`1px solid ${form.host===p.host&&p.host?T.accentDim:T.borderFaint}`,
                    borderRadius:5,color:form.host===p.host&&p.host?T.accent:T.textDim,
                    padding:"5px 11px",fontSize:14,cursor:"pointer",fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {err&&<div style={{background:T.redBg,border:`1px solid ${T.redBorder}`,borderRadius:6,
            padding:"8px 12px",fontSize:14,color:T.red,marginBottom:14}}>{err}</div>}

          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12}}>
            <div style={{gridColumn:"1/-1"}}>
              <label style={LS}>Network Name *</label>
              <input value={form.name} onChange={set("name")} placeholder="e.g. Libera.Chat" style={IS} autoFocus />
            </div>
            <div>
              <label style={LS}>Server Host *</label>
              <input value={form.host} onChange={set("host")} placeholder="irc.libera.chat" style={IS} />
            </div>
            <div style={{display:"flex",gap:8,alignItems:"flex-end"}}>
              <div style={{flex:1}}>
                <label style={LS}>Port</label>
                <input value={form.port} onChange={set("port")} type="number" style={IS} />
              </div>
              <div style={{paddingBottom:1}}>
                <label style={LS}>TLS / SSL</label>
                <button onClick={()=>setForm(f=>({...f,tls:!f.tls,port:!f.tls?"6697":f.port==="6697"?"6667":f.port}))}
                  style={{...IS,width:"auto",padding:"9px 14px",cursor:"pointer",
                    background:form.tls?T.greenBg:T.bg,
                    border:`1px solid ${form.tls?T.green:T.border}`,
                    color:form.tls?T.green:T.textDim,fontWeight:form.tls?700:400}}>
                  {form.tls?"🔒 ON":"🔓 OFF"}
                </button>
              </div>
            </div>
            <div>
              <label style={LS}>Nickname *</label>
              <input value={form.nick} onChange={set("nick")} placeholder="YourNick" style={IS} />
            </div>
            <div>
              <label style={LS}>Alt Nickname</label>
              <input value={form.alt_nick} onChange={set("alt_nick")} placeholder="YourNick_" style={IS} />
            </div>
            <div>
              <label style={LS}>Username</label>
              <input value={form.username} onChange={set("username")} placeholder="yournick" style={IS} />
            </div>
            <div>
              <label style={LS}>Real Name</label>
              <input value={form.realname} onChange={set("realname")} placeholder="Your Name" style={IS} />
            </div>
            <div style={{gridColumn:"1/-1"}}>
              <label style={LS}>Server Password <span style={{opacity:0.6}}>(optional)</span></label>
              <input value={form.password} onChange={set("password")} type="password"
                placeholder="Leave blank if not required" style={IS} />
            </div>
            <div style={{gridColumn:"1/-1"}}>
              <label style={LS}>Auto-join Channels <span style={{opacity:0.6}}>(comma separated)</span></label>
              <input value={form.auto_join} onChange={set("auto_join")} placeholder="#linux, #python, #chat" style={IS} />
            </div>

            <AuthFields form={form} set={set} setForm={setForm} IS={IS} LS={LS} T={T} hasCert={false} onEnter={submit} />
          </div>
        </div>

        <div style={{padding:"14px 20px",borderTop:`1px solid ${T.borderFaint}`,display:"flex",gap:8,justifyContent:"flex-end"}}>
          <button onClick={onClose}
            style={{background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,
              color:T.textDim,padding:"9px 18px",fontSize:15,cursor:"pointer",fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>
            Cancel
          </button>
          <button onClick={submit} disabled={busy}
            style={{background:T.accent,border:"none",borderRadius:6,color:T.bg,
              fontWeight:700,padding:"9px 20px",fontSize:15,cursor:busy?"wait":"pointer",
              fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",opacity:busy?0.6:1}}>
            {busy?"Saving…":"Add & Connect"}
          </button>
        </div>
      </div>
    </div>
  );
}
