import { DirectoryMoveAdmin } from "../components/DirectoryMoveAdmin.jsx";
import { groupFilter, loginFilter, loginAttrOf, whoChoice } from "../directoryPick.js";
import { useEffect, useState } from "react";
import { useTheme } from "../theme.jsx";
import { AuthAPI } from "../api.js";
import { nickColor } from "../helpers.jsx";
import { BackupPanel } from "../components/BackupPanel.jsx";

// ─── Admin Panel ──────────────────────────────────────────────────────────────
export function AdminPanel({ currentUser, onBack, theme, toggleTheme }) {
  const T=useTheme();
  const [users,     setUsers]     = useState([]);
  const [err,       setErr]       = useState("");
  const [showAdd,   setShowAdd]   = useState(false);
  const [editUser,  setEditUser]  = useState(null);
  const [busy,      setBusy]      = useState(false);
  const [dir,       setDir]       = useState(null);   // directory sign-in settings

  const MONO = {fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"};

  useEffect(() => {
    AuthAPI.listUsers().then(setUsers).catch(e=>setErr(e.message));
    AuthAPI.ldapStatus().then(setDir).catch(()=>setDir(null));
  }, []);

  const reload = () => AuthAPI.listUsers().then(setUsers).catch(e=>setErr(e.message));

  const deleteUser = async (id) => {
    if (!confirm("Delete this user? Their networks will also be deleted.")) return;
    await AuthAPI.deleteUser(id);
    reload();
  };

  return (
    <div style={{height:"100dvh",overflowY:"auto",paddingBottom:"env(safe-area-inset-bottom)",background:T.bg,color:T.text,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>
      {/* Header */}
      <div style={{background:T.bgSide,borderBottom:`1px solid ${T.borderFaint}`,padding:"12px 24px",
        display:"flex",alignItems:"center",gap:16}}>
        <div style={{width:32,height:32,borderRadius:9,background:"linear-gradient(135deg,#7eb8f7,#7ef7d0)",
          display:"flex",alignItems:"center",justifyContent:"center",fontSize:17,fontWeight:900,
          color:"#0a1628",fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",flexShrink:0}}>K</div>
        <span style={{...MONO,fontWeight:800,fontSize:16,color:T.textBright}}>KoreChat Admin</span>
        <div style={{flex:1}}/>
        {toggleTheme&&<button onClick={toggleTheme} title="Toggle theme"
          style={{...MONO,background:T.accentBg,border:`1px solid ${T.accentDim}`,borderRadius:6,
            color:T.accent,padding:"4px 9px",fontSize:15,cursor:"pointer",marginRight:4}}>
          {T.label}
        </button>}
        <button onClick={onBack}
          style={{...MONO,background:T.accentBg,border:`1px solid ${T.accentDim}`,borderRadius:6,
            color:T.accent,padding:"5px 14px",fontSize:14,cursor:"pointer"}}>
          ← Back to Chat
        </button>
      </div>

      <div style={{maxWidth:840,margin:"0 auto",padding:"32px 24px"}}>
        <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:24}}>
          <div>
            <div style={{fontSize:21,fontWeight:800,color:T.textBright}}>User Management</div>
            <div style={{fontSize:13,color:T.textFaint,marginTop:3}}>{users.length} user{users.length!==1?"s":""}</div>
          </div>
          <button onClick={()=>setShowAdd(true)}
            style={{...MONO,background:"#7eb8f7",border:"none",borderRadius:7,color:"#0a1628",
              fontWeight:700,padding:"8px 18px",fontSize:14,cursor:"pointer"}}>
            + Add User
          </button>
        </div>

        {err && <div style={{background:T.redBg,border:`1px solid ${T.redBorder}`,borderRadius:6,
          padding:"9px 12px",fontSize:15,color:T.red,marginBottom:16}}>{err}</div>}

        {dir&&<DirectoryCard info={dir} T={T} MONO={MONO} onChanged={()=>{reload();AuthAPI.ldapStatus().then(setDir).catch(()=>{});}}/>}

        <div style={{background:T.bgPanel,border:`1px solid ${T.borderFaint}`,borderRadius:10,overflow:"hidden"}}>
          {users.map((u,i)=>(
            <div key={u.id} style={{display:"flex",alignItems:"center",gap:14,padding:"14px 18px",
              borderBottom:i<users.length-1?`1px solid ${T.border}`:"none",
              background:u.id===currentUser.id?T.accentBg:"transparent"}}>
              <div style={{width:36,height:36,borderRadius:"50%",background:nickColor(u.username)+"18",
                border:`1.5px solid ${nickColor(u.username)}33`,display:"flex",alignItems:"center",
                justifyContent:"center",fontSize:16,fontWeight:700,color:nickColor(u.username),
                fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",flexShrink:0}}>
                {(u.username[0]||"?").toUpperCase()}
              </div>
              <div style={{flex:1,minWidth:0}}>
                <div style={{display:"flex",alignItems:"center",gap:8}}>
                  <span style={{fontWeight:600,fontSize:15,color:T.textBright}}>{u.display_name||u.username}</span>
                  {u.id===currentUser.id&&<span style={{...MONO,fontSize:10,color:T.accent,
                    background:T.accentBg,border:`1px solid ${T.accentDim}`,borderRadius:3,padding:"1px 5px"}}>you</span>}
                  {u.auth_source==="ldap"&&<span title="Signs in with the directory" style={{...MONO,fontSize:10,color:T.textDim,
                    background:T.bg,border:`1px solid ${T.border}`,borderRadius:3,padding:"1px 5px"}}>directory</span>}
                  {u.disabled_at&&<span title="Not in the directory any more, or no longer allowed. Signed out and kept disconnected from IRC; history is kept. Signs in again if the directory allows them."
                    style={{...MONO,fontSize:10,color:T.red,background:T.redBg,border:`1px solid ${T.redBorder}`,borderRadius:3,padding:"1px 5px"}}>switched off</span>}
                </div>
                <div style={{fontSize:13,color:T.textFaint,marginTop:1}}>@{u.username}
                  {u.auth_source==="ldap"&&u.directory_checked_at&&<span title={new Date(u.directory_checked_at).toLocaleString()}> · confirmed by the directory {ago(u.directory_checked_at)}</span>}
                  {u.auth_source==="ldap"&&!u.directory_checked_at&&<span> · not confirmed yet</span>}
                </div>
              </div>
              <div style={{display:"flex",alignItems:"center",gap:8,flexShrink:0}}>
                <span style={{...MONO,fontSize:11,padding:"2px 8px",borderRadius:4,
                  background:u.role==="admin"?T.amberBg:T.border,
                  border:`1px solid ${u.role==="admin"?T.amberBorder:T.borderFaint}`,
                  color:u.role==="admin"?T.amber:T.textFaint}}>
                  {u.role}
                </span>
                <button onClick={()=>setEditUser(u)}
                  style={{...MONO,background:"transparent",border:`1px solid ${T.border}`,borderRadius:5,
                    color:T.textDim,padding:"4px 10px",fontSize:12,cursor:"pointer"}}>
                  Edit
                </button>
                {u.id!==currentUser.id && (
                  <button onClick={()=>deleteUser(u.id)}
                    style={{...MONO,background:"transparent",border:`1px solid ${T.redBorder}`,borderRadius:5,
                      color:T.red+"60",padding:"4px 10px",fontSize:12,cursor:"pointer"}}
                    onMouseEnter={e=>e.currentTarget.style.color=T.red}
                    onMouseLeave={e=>e.currentTarget.style.color=T.red+"60"}>
                    Delete
                  </button>
                )}
              </div>
            </div>
          ))}
          {users.length===0&&(
            <div style={{...MONO,padding:"32px",textAlign:"center",fontSize:13,color:T.textFaint}}>
              No users yet
            </div>
          )}
        </div>

        <div style={{marginTop:28}}>
          <div style={{fontSize:17,fontWeight:800,color:T.textBright,marginBottom:10}}>Backup and restore</div>
          <BackupPanel scope="instance" T={T} MONO={MONO}/>
        </div>
      </div>

      {(showAdd||editUser) && (
        <UserFormModal
          user={editUser}
          onClose={()=>{setShowAdd(false);setEditUser(null);}}
          onSave={async(body)=>{
            setBusy(true);
            try {
              if (editUser) await AuthAPI.updateUser(editUser.id, body);
              else await AuthAPI.createUser(body);
              await reload();
              setShowAdd(false); setEditUser(null);
            } catch(e) { setErr(e.message); }
            finally { setBusy(false); }
          }}
          busy={busy}
        />
      )}
    </div>
  );
}

// Directory sign-in: what is set up (the settings live in the server's
// environment) and a button that checks it works.
// "5 min ago", "3 h ago", "2 days ago".
function ago(iso) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 90) return "just now";
  if (s < 5400) return Math.round(s / 60) + " min ago";
  if (s < 129600) return Math.round(s / 3600) + " h ago";
  return Math.round(s / 86400) + " days ago";
}

function DirectoryCard({ info, T, MONO, onChanged }) {
  const [rc, setRc] = useState(null);       // result of a re-check run from here
  const [rcBusy, setRcBusy] = useState(false);
  const recheck = async (force) => {
    setRcBusy(true);
    try { setRc(await AuthAPI.ldapRecheck(force)); onChanged?.(); }
    catch (e) { setRc({ error: String(e.message || e) }); }
    finally { setRcBusy(false); }
  };
  const report = rc || info.last_recheck;
  const [name, setName] = useState("");
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true); setRes(null);
    try { setRes(await AuthAPI.ldapTest(name.trim())); }
    catch (e) { setRes({ error: String(e.message || e) }); }
    finally { setBusy(false); }
  };
  const card = {background:T.bgPanel,border:`1px solid ${T.borderFaint}`,borderRadius:10,padding:"16px 18px",marginBottom:20};
  const [editing, setEditing] = useState(false);
  const afterSave = () => { setEditing(false); onChanged?.(); };
  if (!info.enabled) {
    return (
      <div style={card} data-testid="directory-card">
        <div style={{fontWeight:700,color:T.textBright,marginBottom:4}}>Directory sign-in</div>
        <div style={{fontSize:13,color:T.textFaint,lineHeight:1.5}}>
          Off. People can sign in with an LDAP directory account once a server address and search base are set.
        </div>
        {!editing&&<button onClick={()=>setEditing(true)} style={{...MONO,marginTop:10,background:T.accentBg,border:`1px solid ${T.accentDim}`,borderRadius:6,color:T.accent,padding:"7px 14px",fontSize:13,cursor:"pointer"}}>Set up directory sign-in</button>}
        {editing&&<DirectorySettingsForm T={T} MONO={MONO} onDone={afterSave} onCancel={()=>setEditing(false)}/>}
      </div>
    );
  }
  const row = (k, v) => v ? (<div style={{display:"flex",gap:10,fontSize:13,marginTop:3}}><span style={{...MONO,width:120,color:T.textFaint,flexShrink:0}}>{k}</span><span style={{color:T.text,wordBreak:"break-all"}}>{v}</span></div>) : null;
  const yes = v => (v ? "yes" : "no");
  return (
    <div style={card} data-testid="directory-card">
      <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:6}}>
        <span style={{fontWeight:700,color:T.textBright}}>Directory sign-in</span>
        <span style={{...MONO,fontSize:11,padding:"1px 8px",borderRadius:10,color:T.green,border:`1px solid ${T.green}55`}}>on</span>
      </div>
      {row("Server", info.url)}
      {row("Encryption", {ldaps:"TLS (ldaps)",starttls:"TLS (StartTLS)",none:"none (plain text)"}[info.tls]||info.tls)}
      {row("Lookup account", info.bind_dn||"anonymous")}
      {row("People found in", info.user_base)}
      {row("Search filter", info.user_filter)}
      {row("Username field", info.username_attr)}
      {row("Who may sign in", info.allow_filter||"everyone the search finds")}
      {row("Admins", info.admin_filter||"set by hand in this list")}
      <div style={{display:"flex",gap:8,alignItems:"center",marginTop:14,flexWrap:"wrap"}}>
        <input aria-label="Person to look up" value={name} onChange={e=>setName(e.target.value)} placeholder="Username to look up (optional)"
          onKeyDown={e=>e.key==="Enter"&&run()}
          style={{background:T.bg,border:`1px solid ${T.border}`,borderRadius:6,color:T.text,padding:"7px 10px",fontSize:14,outline:"none",width:240}}/>
        <button onClick={run} disabled={busy}
          style={{...MONO,background:T.accentBg,border:`1px solid ${T.accentDim}`,borderRadius:6,color:T.accent,padding:"7px 14px",fontSize:13,cursor:"pointer"}}>
          {busy?"Testing…":"Test connection"}
        </button>
      </div>
      {!editing&&<button onClick={()=>setEditing(true)} style={{...MONO,marginTop:12,background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,color:T.textDim,padding:"6px 12px",fontSize:12,cursor:"pointer"}}>Edit settings</button>}
      {editing&&<DirectorySettingsForm T={T} MONO={MONO} onDone={afterSave} onCancel={()=>setEditing(false)}/>}
      <DirectoryMoveAdmin T={T} MONO={MONO}/>
      <div style={{marginTop:16,paddingTop:12,borderTop:`1px solid ${T.border}`}}>
        <div style={{fontSize:13,color:T.textDim,lineHeight:1.5}}>
          {info.recheck_seconds>0
            ? <>Everyone who signs in with the directory is confirmed again every {info.recheck_seconds>=3600?(info.recheck_seconds/3600)+" h":Math.round(info.recheck_seconds/60)+" min"}. Someone who is gone, or no longer allowed, is signed out, disconnected from IRC and switched off (their history stays).</>
            : <>Automatic re-checks are off (<code>LDAP_RECHECK_INTERVAL</code>). People removed from the directory keep their session until you re-check.</>}
        </div>
        <div style={{display:"flex",gap:8,alignItems:"center",marginTop:8,flexWrap:"wrap"}}>
          <button onClick={()=>recheck(false)} disabled={rcBusy}
            style={{...MONO,background:T.accentBg,border:`1px solid ${T.accentDim}`,borderRadius:6,color:T.accent,padding:"7px 14px",fontSize:13,cursor:"pointer"}}>
            {rcBusy?"Checking…":"Re-check everyone now"}
          </button>
        </div>
        {report&&(
          <div data-testid="recheck-result" style={{marginTop:8,fontSize:13,lineHeight:1.6,color:report.error||report.unavailable?T.red:T.text}}>
            {report.error?report.error:report.unavailable
              ? "The directory could not be reached, so nobody was changed."
              : <>
                  {report.at&&<span style={{color:T.textFaint}}>{ago(report.at)}: </span>}
                  {report.confirmed} of {report.checked} confirmed
                  {report.disabled?.length>0&&<> · switched off: {report.disabled.join(", ")}</>}
                  {report.enabled?.length>0&&<> · switched back on: {report.enabled.join(", ")}</>}
                  {report.unsure>0&&<> · {report.unsure} unclear (left as they are)</>}
                </>}
            {report.held&&(
              <div style={{color:T.amber,marginTop:4}}>
                Held: {report.would_disable.length} of {report.checked} people look removed ({report.would_disable.join(", ")}), which is more likely a settings mistake than a real change. Nobody was switched off.
                {" "}<button onClick={()=>{ if(window.confirm("Switch off these "+report.would_disable.length+" people and end their sessions?")) recheck(true); }} disabled={rcBusy}
                  style={{...MONO,background:"transparent",border:`1px solid ${T.amberBorder}`,borderRadius:5,color:T.amber,padding:"2px 10px",fontSize:12,cursor:"pointer"}}>Switch them off anyway</button>
              </div>
            )}
          </div>
        )}
      </div>
      {res&&(
        <div data-testid="directory-result" style={{marginTop:10,fontSize:13,lineHeight:1.6,color:res.error?T.red:T.text}}>
          <div>Connected: {yes(res.connected)} · Lookup account signed in: {yes(res.bound)}</div>
          {res.found!==undefined&&(
            <div>
              {res.found
                ? <>Found {res.dn}. May sign in: {yes(res.allowed!==false)}{res.admin!==undefined&&<> · Would be admin: {yes(res.admin)}</>}</>
                : "That person was not found."}
            </div>
          )}
          {res.error&&<div>{res.error}</div>}
        </div>
      )}
    </div>
  );
}

// Edits the directory settings. Anything the server's environment sets is
// shown but cannot be changed here; the lookup password is never sent back.
function DirectorySettingsForm({ T, MONO, onDone, onCancel }) {
  const [cur, setCur] = useState(null);
  const [f, setF] = useState(null);
  const [pw, setPw] = useState("");
  const [clearPw, setClearPw] = useState(false);
  const [who, setWho] = useState("");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState(null);       // {ok, text}
  const [test, setTest] = useState(null);
  const [choices, setChoices] = useState(null); // groups and fields read from the directory
  const [customOn, setCustomOn] = useState({}); // which "who may" boxes are showing a typed filter
  useEffect(() => {
    AuthAPI.ldapSettings().then(s => {
      setCur(s);
      setF({ url: s.url||"", bind_dn: s.bind_dn||"", user_base: s.user_base||"", user_filter: s.user_filter||"",
        username_attr: s.username_attr||"", display_attr: s.display_attr||"", allow_filter: s.allow_filter||"",
        admin_filter: s.admin_filter||"", group_base: s.group_base||"", starttls: s.starttls!==false, ca_cert: s.ca_cert||"",
        recheck_minutes: Math.round((s.recheck_seconds||0)/60) });
    }).catch(e => setMsg({ ok:false, text:String(e.message||e) }));
  }, []);
  if (!f || !cur) return <div style={{marginTop:12,fontSize:13,color:T.textFaint}}>{msg?msg.text:"Loading…"}</div>;
  const locked = cur.locked || {};
  const body = () => ({
    url: f.url, bind_dn: f.bind_dn, user_base: f.user_base, user_filter: f.user_filter, username_attr: f.username_attr,
    display_attr: f.display_attr, allow_filter: f.allow_filter, admin_filter: f.admin_filter, group_base: f.group_base,
    starttls: f.starttls, ca_cert: f.ca_cert, recheck_seconds: Math.max(0, Math.round(Number(f.recheck_minutes)||0)) * 60,
    bind_password: pw, clear_bind_password: clearPw,
  });
  const run = async (kind) => {
    setBusy(kind); setMsg(null); setTest(null);
    try {
      if (kind === "browse") setChoices(await AuthAPI.ldapBrowse(body()));
      else if (kind === "test") setTest(await AuthAPI.ldapTrySettings({ ...body(), username: who.trim() }));
      else if (kind === "save") { await AuthAPI.ldapSave(body()); onDone(); }
      else if (kind === "reset") {
        if (!window.confirm("Remove everything saved here and go back to the server's environment settings?")) return;
        await AuthAPI.ldapReset(); onDone();
      }
    } catch (e) { setMsg({ ok:false, text:String(e.message||e) }); }
    finally { setBusy(""); }
  };
  const input = { background:T.bg, border:`1px solid ${T.border}`, borderRadius:6, color:T.text, padding:"6px 9px", fontSize:13, outline:"none", width:"100%", boxSizing:"border-box" };
  const field = (key, label, hint, extra={}) => (
    <label style={{display:"block",marginTop:10}}>
      <span style={{...MONO,fontSize:11,color:T.textFaint}}>{label}{locked[extra.lockKey||key]&&<span title="Set by the server's environment" style={{color:T.amber}}> · set by the environment</span>}</span>
      <input aria-label={label} value={f[key]} disabled={!!locked[extra.lockKey||key]} type={extra.type||"text"}
        onChange={e=>setF({...f,[key]:e.target.value})}
        style={{...input,opacity:locked[extra.lockKey||key]?0.6:1}}/>
      {hint&&<span style={{fontSize:11,color:T.textFaint}}>{hint}</span>}
    </label>
  );
  const pwLocked = !!locked.bind_password;
  const lockTag = k => locked[k] && <span title="Set by the server's environment" style={{color:T.amber}}> · set by the environment</span>;
  const select = (label, value, onPick, options, k) => (
    <select aria-label={label} value={value} disabled={!!locked[k]} onChange={e=>onPick(e.target.value)}
      style={{...input,opacity:locked[k]?0.6:1}}>
      {options.map(([v,l])=><option key={v} value={v}>{l}</option>)}
    </select>
  );
  const head = (label, k, hint) => (
    <>
      <span style={{...MONO,fontSize:11,color:T.textFaint}}>{label}{lockTag(k)}</span>
      {hint&&<span style={{display:"block",fontSize:11,color:T.textFaint}}>{hint}</span>}
    </>
  );
  // A name field (username, display name): a list of the fields people have, once loaded.
  const fieldPick = (key, label, hint, optional) => {
    if (!choices) return field(key, label, hint);
    const names = [...new Set([...choices.fields, f[key]].filter(Boolean))];
    return (
      <label style={{display:"block",marginTop:10}}>
        {head(label, key)}
        {select(label, f[key], v=>setF({...f,[key]:v}), [...(optional?[["","(none)"]]:[]), ...names.map(n=>[n,n])], key)}
        {hint&&<span style={{fontSize:11,color:T.textFaint}}>{hint}</span>}
      </label>
    );
  };
  const searchPick = () => {
    if (!choices) return field("user_filter","Search filter","must contain {username}");
    const attr = loginAttrOf(f.user_filter);
    const custom = customOn.user_filter || attr === null;
    const names = [...new Set([...choices.fields, attr].filter(Boolean))];
    return (
      <div style={{marginTop:10}}>
        <label style={{display:"block"}}>
          {head("Search filter","user_filter")}
          {select("Search filter", custom?"__custom":attr,
            v=>{ if (v==="__custom") setCustomOn({...customOn,user_filter:true}); else { setCustomOn({...customOn,user_filter:false}); setF({...f,user_filter:loginFilter(v)}); } },
            [...names.map(n=>[n,`People sign in with their ${n}`]),["__custom","A filter I write myself…"]], "user_filter")}
        </label>
        {custom&&field("user_filter","Search filter (written by hand)","must contain {username}",{lockKey:"user_filter"})}
      </div>
    );
  };
  // "Who may…": everyone, members of a group from the directory, or a filter written by hand.
  const whoPick = (key, label, noneLabel, hint) => {
    if (!choices) return field(key, label, hint);
    const w = whoChoice(f[key]);
    const custom = customOn[key] || w.kind === "custom";
    const groups = choices.groups.slice();
    if (w.kind === "group" && !groups.some(g => g.name === w.name)) groups.push({ name: w.name, members: null });
    return (
      <div style={{marginTop:10}}>
        <label style={{display:"block"}}>
          {head(label, key)}
          {select(label, custom?"__custom":w.kind==="group"?"g:"+w.name:"",
            v=>{ if (v==="__custom") { setCustomOn({...customOn,[key]:true}); return; }
              // Groups are searched under "where groups are searched"; when that is empty the
              // filter would look under the people, so fill it with where they were found.
              const fillBase = v.startsWith("g:") && !f.group_base.trim() && !locked.group_base && choices.group_base;
              setCustomOn({...customOn,[key]:false});
              setF({...f,[key]:v.startsWith("g:")?groupFilter(v.slice(2)):"",...(fillBase?{group_base:choices.group_base}:{})}); },
            [["",noneLabel], ...groups.map(g=>["g:"+g.name, g.members===null?`Members of ${g.name}`:`Members of ${g.name} (${g.members})`]), ["__custom","A filter I write myself…"]], key)}
        </label>
        {custom&&field(key,`${label} (written by hand)`,"{username} and {dn} are available",{lockKey:key})}
      </div>
    );
  };
  return (
    <div data-testid="directory-form" style={{marginTop:14,paddingTop:12,borderTop:`1px solid ${T.border}`}}>
      <div style={{fontWeight:600,color:T.textBright,fontSize:14}}>Directory settings</div>
      {field("url","Server address","for example ldaps://ldap.example.org:636")}
      {field("user_base","People are found in","for example ou=people,dc=example,dc=org")}
      {field("bind_dn","Lookup account","leave empty to search without signing in")}
      <label style={{display:"block",marginTop:10}}>
        <span style={{...MONO,fontSize:11,color:T.textFaint}}>Lookup password{pwLocked&&<span style={{color:T.amber}}> · set by the environment</span>}</span>
        <input aria-label="Lookup password" type="password" autoComplete="new-password" value={pw} disabled={pwLocked||!cur.can_save_password||clearPw}
          placeholder={cur.bind_password_set?(cur.bind_password_from==="environment"?"set by the environment":"saved (type to replace)"):"none"}
          onChange={e=>setPw(e.target.value)} style={{...input,opacity:pwLocked||!cur.can_save_password?0.6:1}}/>
        {!cur.can_save_password&&!pwLocked&&<span style={{fontSize:11,color:T.textFaint}}>To save a password here, set SETTINGS_KEY on the server (openssl rand -hex 32) and restart. Or set LDAP_BIND_PASSWORD.</span>}
        {cur.bind_password_from==="saved"&&!pwLocked&&<label style={{display:"flex",gap:6,alignItems:"center",fontSize:12,color:T.textDim,marginTop:4}}>
          <input type="checkbox" checked={clearPw} onChange={e=>{setClearPw(e.target.checked);setPw("");}}/> Remove the saved password</label>}
      </label>
      <div style={{marginTop:12,display:"flex",gap:10,alignItems:"center",flexWrap:"wrap"}}>
        <button type="button" onClick={()=>run("browse")} disabled={!!busy} style={{...MONO,background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,color:T.textDim,padding:"7px 12px",fontSize:13,cursor:"pointer"}}>{busy==="browse"?"Reading the directory…":choices?"Read the directory again":"Choose from the directory"}</button>
        <span style={{fontSize:11,color:T.textFaint,flex:1,minWidth:200}}>{choices
          ? `Found ${choices.groups.length} group${choices.groups.length===1?"":"s"} under ${choices.group_base||"the people"} and ${choices.fields.length} field${choices.fields.length===1?"":"s"}${choices.sample_size?` (fields read from ${choices.sample_size} people)`:""}.${choices.groups.length===0?" If your groups are somewhere else, fill in \"Where groups are searched\" and choose again.":""}${choices.truncated?" Only the first groups are listed; write a filter by hand for others.":""}`
          : "Fill in the server, where people are found and the lookup account first. The settings below then become lists."}</span>
      </div>
      {searchPick()}
      {fieldPick("username_attr","Username field")}
      {fieldPick("display_attr","Display name field",null,true)}
      {whoPick("allow_filter","Who may sign in","Everyone the search finds","empty means everyone the search finds; {username} and {dn} are available")}
      {whoPick("admin_filter","Who is an admin","Nobody; set by hand in the user list","empty means set by hand in the user list")}
      {field("group_base","Where groups are searched","empty means the same place as people")}
      <label style={{display:"block",marginTop:10}}>
        <span style={{...MONO,fontSize:11,color:T.textFaint}}>Directory's certificate (only if it is not from a public authority)</span>
        <textarea aria-label="Directory's certificate" value={f.ca_cert} spellCheck={false} rows={f.ca_cert?6:3}
          placeholder={"-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----"}
          onChange={e=>setF({...f,ca_cert:e.target.value})}
          style={{...input,fontFamily:"ui-monospace,Menlo,Consolas,monospace",fontSize:12,resize:"vertical"}}/>
        <span style={{fontSize:11,color:T.textFaint}}>Paste the certificate (never a private key) of the authority that signed the directory's certificate, or the directory's own certificate if it signs itself. A certificate from a public authority such as Let's Encrypt needs nothing here.</span>
      </label>
      {(cur.ca_certs||[]).length>0&&f.ca_cert.trim()===(cur.ca_cert||"").trim()&&(
        <div data-testid="directory-cert-info" style={{marginTop:4,fontSize:12,color:T.textDim,lineHeight:1.6}}>
          {cur.ca_certs.map((c,i)=>(
            <div key={i}>Trusted: {c.subject} · {c.is_ca?"authority":"server certificate"} · valid until {String(c.not_after).slice(0,10)}</div>
          ))}
        </div>
      )}
      <label style={{display:"flex",gap:8,alignItems:"center",marginTop:10,fontSize:13,color:locked.starttls?T.textFaint:T.text}}>
        <input type="checkbox" checked={f.starttls} disabled={!!locked.starttls} onChange={e=>setF({...f,starttls:e.target.checked})}/>
        Upgrade a plain ldap:// connection to TLS (StartTLS){locked.starttls&&<span style={{color:T.amber}}> · set by the environment</span>}
      </label>
      {field("recheck_minutes","Confirm people again every (minutes, 0 = never)",null,{type:"number",lockKey:"recheck_seconds"})}
      <div style={{fontSize:11,color:T.textFaint,marginTop:8}}>Plain ldap:// without TLS, and a certificate file on the server (LDAP_CA_FILE), can only be set in the server's environment.</div>

      <div style={{display:"flex",gap:8,alignItems:"center",marginTop:14,flexWrap:"wrap"}}>
        <input aria-label="Person to try" value={who} onChange={e=>setWho(e.target.value)} placeholder="Username to try (optional)" style={{...input,width:220}}/>
        <button onClick={()=>run("test")} disabled={!!busy} style={{...MONO,background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,color:T.textDim,padding:"7px 12px",fontSize:13,cursor:"pointer"}}>{busy==="test"?"Testing…":"Test these settings"}</button>
        <button onClick={()=>run("save")} disabled={!!busy} style={{...MONO,background:T.accentBg,border:`1px solid ${T.accentDim}`,borderRadius:6,color:T.accent,padding:"7px 14px",fontSize:13,cursor:"pointer"}}>{busy==="save"?"Saving…":"Save"}</button>
        <button onClick={onCancel} disabled={!!busy} style={{...MONO,background:"transparent",border:"none",color:T.textFaint,padding:"7px 8px",fontSize:13,cursor:"pointer"}}>Cancel</button>
        {cur.has_saved_settings&&<button onClick={()=>run("reset")} disabled={!!busy} style={{...MONO,marginLeft:"auto",background:"transparent",border:`1px solid ${T.redBorder}`,borderRadius:6,color:T.red,padding:"6px 10px",fontSize:12,cursor:"pointer"}}>Remove saved settings</button>}
      </div>
      {msg&&<div data-testid="directory-form-message" style={{marginTop:8,fontSize:13,color:msg.ok?T.green:T.red}}>{msg.text}</div>}
      {test&&(
        <div data-testid="directory-form-test" style={{marginTop:8,fontSize:13,lineHeight:1.6,color:test.error?T.red:T.text}}>
          <div>Connected: {test.connected?"yes":"no"} · Lookup account signed in: {test.bound?"yes":"no"}</div>
          {test.found!==undefined&&<div>{test.found?<>Found {test.dn}. May sign in: {test.allowed===false?"no":"yes"}{test.admin!==undefined&&<> · Would be admin: {test.admin?"yes":"no"}</>}</>:"That person was not found."}</div>}
          {test.error&&<div>{test.error}</div>}
        </div>
      )}
    </div>
  );
}

export function UserFormModal({ user, onClose, onSave, busy }) {
  const T=useTheme();
  const isEdit = !!user;
  const fromDirectory = user?.auth_source==="ldap";
  const [form, setForm] = useState({
    username:     user?.username     || "",
    display_name: user?.display_name || "",
    role:         user?.role         || "user",
    password:     "",
    password2:    "",
  });
  const [err, setErr] = useState("");
  const set = k => e => setForm(f=>({...f,[k]:e.target.value}));

  const IS = {background:T.bg,border:`1px solid ${T.border}`,borderRadius:6,
    color:T.text,padding:"9px 11px",fontSize:15,outline:"none",width:"100%",boxSizing:"border-box"};
  const LS = {display:"block",fontSize:11,color:T.textMono,marginBottom:5,
    fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",textTransform:"uppercase",letterSpacing:"0.07em"};

  const submit = async () => {
    setErr("");
    if (!isEdit && !form.username) { setErr("Username is required."); return; }
    if (!isEdit && form.password.length < 8) { setErr("Password must be at least 8 characters."); return; }
    if (!fromDirectory && form.password && form.password !== form.password2) { setErr("Passwords do not match."); return; }
    const body = { display_name: form.display_name, role: form.role };
    if (!isEdit) body.username = form.username;
    if (form.password && !fromDirectory) body.password = form.password;
    await onSave(body);
  };

  return (
    <div style={{position:"fixed",inset:0,background:"#000000bb",zIndex:400,display:"flex",
      alignItems:"center",justifyContent:"center"}} onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div style={{background:T.bgPanel,border:`1px solid ${T.accentDim}`,borderRadius:12,width:420,
        boxShadow:"0 32px 96px #000e",overflow:"hidden"}}>
        <div style={{padding:"16px 20px 12px",borderBottom:`1px solid ${T.borderFaint}`,display:"flex",
          alignItems:"center",justifyContent:"space-between"}}>
          <span style={{fontSize:15,fontWeight:800,color:T.textBright,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>
            {isEdit?"Edit User":"Add User"}
          </span>
          <button onClick={onClose} style={{background:"none",border:"none",color:T.textFaint,fontSize:21,cursor:"pointer"}}>×</button>
        </div>
        <div style={{padding:"16px 20px"}}>
          {err&&<div style={{background:T.redBg,border:`1px solid ${T.redBorder}`,borderRadius:6,
            padding:"8px 12px",fontSize:14,color:T.red,marginBottom:12}}>{err}</div>}
          <div style={{display:"flex",flexDirection:"column",gap:12}}>
            {!isEdit && <div><label style={LS}>Username *</label><input value={form.username} onChange={set("username")} style={IS} autoFocus /></div>}
            <div><label style={LS}>Display Name</label><input value={form.display_name} onChange={set("display_name")} style={IS} /></div>
            <div>
              <label style={LS}>Role</label>
              <select value={form.role} onChange={set("role")} style={{...IS,cursor:"pointer"}}>
                <option value="user">user</option>
                <option value="admin">admin</option>
              </select>
            </div>
            {fromDirectory?(
              <div style={{fontSize:13,color:T.textFaint,lineHeight:1.5}}>This person signs in with the directory, so there is no password to set here.</div>
            ):(<>
              <div><label style={LS}>{isEdit?"New Password (leave blank to keep)":"Password *"}</label><input type="password" value={form.password} onChange={set("password")} style={IS} /></div>
              <div><label style={LS}>Confirm Password</label><input type="password" value={form.password2} onChange={set("password2")} style={IS} onKeyDown={e=>e.key==="Enter"&&submit()} /></div>
            </>)}
          </div>
        </div>
        <div style={{padding:"12px 20px 16px",borderTop:`1px solid ${T.borderFaint}`,display:"flex",gap:8,justifyContent:"flex-end"}}>
          <button onClick={onClose} style={{background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,
            color:T.textDim,padding:"8px 16px",fontSize:15,cursor:"pointer",fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>
            Cancel
          </button>
          <button onClick={submit} disabled={busy} style={{background:T.accent,border:"none",borderRadius:6,
            color:T.bg,fontWeight:700,padding:"8px 18px",fontSize:15,cursor:busy?"wait":"pointer",
            fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",opacity:busy?0.6:1}}>
            {busy?"Saving…":isEdit?"Save Changes":"Add User"}
          </button>
        </div>
      </div>
    </div>
  );
}
