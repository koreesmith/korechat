import React from "react";
import { BackupPanel } from "./BackupPanel.jsx";
import { PushSettings } from "./PushSettings.jsx";
import { InstallApp } from "./InstallApp.jsx";
import { PasskeySettings } from "./PasskeySettings.jsx";
import { DirectoryMove } from "./DirectoryMove.jsx";
import { AvatarSharing } from "./AvatarSharing.jsx";
import { THEMES, useTheme } from "../theme.jsx";
import { API } from "../api.js";
import { Avatar, _avatarCache } from "./Avatar.jsx";
import { rememberServices, setRememberServices } from "../history.js";
import { sendTypingEnabled, setSendTypingEnabled } from "../typing.js";
import { previewsEnabled, setPreviewsEnabled } from "../linkPreview.js";
import { pauseNote, pauseUntil, setGlobalKeywords } from "../notifyRules.js";
import { AWAY_CHOICES, awayHours } from "../digest.js";
import { externalAvatarsEnabled, setExternalAvatarsEnabled } from "../avatars.js";
import { requestNotifPermission } from "../config.js";

// ─── Logs Modal ───────────────────────────────────────────────────────────────
export function UserSettingsModal({ onClose, notifPerms, setNotifPerms, notifPrefs, saveNotifPrefs, compactMode, setCompactMode, msgSize, setMsgSize, currentUser, onUpdated, onLogout, theme, onSelectTheme, initialTab, onOpenSearch, muted }) {
  const T = useTheme();
  const MONO = { fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif" };
  const IS = {
    width:"100%", padding:"7px 10px", borderRadius:5, fontSize:14,
    border:`1px solid ${T.border}`, background:T.bgInput||T.bg, color:T.text,
    outline:"none", boxSizing:"border-box",
  };
  const LS = { display:"block", fontSize:12, color:T.textDim, marginBottom:4,
    ...MONO, textTransform:"uppercase", letterSpacing:"0.05em" };

  // ── tab state ────────────────────────────────────────────────────────────
  const [tab, setTab] = React.useState(initialTab || "profile");

  // ── settings state ───────────────────────────────────────────────────────
  const [settings, setSettings]     = React.useState(null);
  const [settingsSaving, setSS]     = React.useState(false);
  const [settingsMsg, setSettingsMsg]= React.useState("");

  // ── log tools state ──────────────────────────────────────────────────────
  const [logNets,   setLogNets]   = React.useState([]);
  const [scope, setScope] = React.useState({ network_id:"", date_from:"", date_to:"" });
  const [saved, setSaved] = React.useState(null); // messages kept for the chosen scope
  const [exporting, setExporting] = React.useState(false);
  const [deleteConfirm, setDeleteConfirm] = React.useState(false);

  // ── profile tab state ────────────────────────────────────────────────────
  const [profileTab,   setProfileTab]   = React.useState("avatar");
  const [extAvatars,   setExtAvatars]   = React.useState(externalAvatarsEnabled);
  const [keepSvc,      setKeepSvc]      = React.useState(rememberServices);
  const [previews,     setPreviews]     = React.useState(previewsEnabled);
  const [sendTyping,   setSendTyping]   = React.useState(sendTypingEnabled);
  const [preview,      setPreview]      = React.useState(currentUser?.avatar_url || null);
  const [file,         setFile]         = React.useState(null);
  const [uploading,    setUploading]    = React.useState(false);
  const [uploadErr,    setUploadErr]    = React.useState("");
  const [curPw,        setCurPw]        = React.useState("");
  const [newPw,        setNewPw]        = React.useState("");
  const [newPw2,       setNewPw2]       = React.useState("");
  const [pwSaving,     setPwSaving]     = React.useState(false);
  const [pwErr,        setPwErr]        = React.useState("");
  const [pwOk,         setPwOk]         = React.useState(false);
  const [dataExporting, setDataExporting] = React.useState(false);
  const [delPw,        setDelPw]        = React.useState("");
  const [deleting,     setDeleting]     = React.useState(false);
  const [delErr,       setDelErr]       = React.useState("");
  const [delConfirm,   setDelConfirm]   = React.useState(false);
  const fileRef = React.useRef();

  // ── profile handlers ─────────────────────────────────────────────────────
  const handleFileChange = e => {
    const f = e.target.files[0];
    if (!f) return;
    setFile(f); setPreview(URL.createObjectURL(f)); setUploadErr("");
  };
  const handleUpload = async () => {
    if (!file) return;
    setUploading(true); setUploadErr("");
    try {
      const updated = await API.uploadAvatar(file);
      if (updated.error) { setUploadErr(updated.error); return; }
      delete _avatarCache[currentUser.username];
      onUpdated?.(updated);
      setFile(null);
    } catch(e) { setUploadErr(String(e)); }
    finally { setUploading(false); }
  };
  const handlePassword = async () => {
    setPwErr(""); setPwOk(false);
    if (newPw !== newPw2) { setPwErr("Passwords do not match"); return; }
    if (newPw.length < 8) { setPwErr("Password must be at least 8 characters"); return; }
    setPwSaving(true);
    try {
      const updated = await API.updateProfile({ current_password: curPw, new_password: newPw });
      if (updated.error) { setPwErr(updated.error); return; }
      setCurPw(""); setNewPw(""); setNewPw2(""); setPwOk(true);
      onUpdated?.(updated);
    } catch(e) { setPwErr(String(e)); }
    finally { setPwSaving(false); }
  };
  const handleExportData = () => {
    setDataExporting(true);
    fetch("/api/v1/export/user-data", { credentials:"include" })
      .then(async r => {
        const blob = await r.blob();
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = `korechat-export-${new Date().toISOString().slice(0,10)}.zip`;
        a.click();
        URL.revokeObjectURL(a.href);
      })
      .catch(()=>{})
      .finally(()=>setDataExporting(false));
  };
  const handleDeleteAccount = async () => {
    setDelErr(""); setDeleting(true);
    try {
      const r = await fetch("/api/v1/profile", {
        method:"DELETE", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify({ password: delPw }),
      });
      if (r.status === 204) { onLogout?.(); return; }
      const data = await r.json().catch(()=>({}));
      setDelErr(data.error || "Failed to delete account");
    } catch(e) { setDelErr(String(e)); }
    finally { setDeleting(false); }
  };

  // ── load settings + networks on mount ───────────────────────────────────
  React.useEffect(() => {
    fetch("/api/v1/logs/settings", { credentials:"include" })
      .then(r=>r.json()).then(s=>setSettings(s)).catch(()=>{});
    fetch("/api/v1/logs/networks", { credentials:"include" })
      .then(r=>r.json()).then(n=>setLogNets(Array.isArray(n)?n:[])).catch(()=>{});
  }, []);

  // ── how many messages are kept for the chosen scope ──────────────────────
  const countKept = React.useCallback(() => {
    const p = new URLSearchParams({ limit:"1", offset:"0" });
    Object.entries(scope).forEach(([k,v])=>{ if(v) p.set(k,v); });
    fetch(`/api/v1/logs?${p}`, { credentials:"include" })
      .then(r=>r.json()).then(res=>setSaved(typeof res.total==="number"?res.total:null))
      .catch(()=>setSaved(null));
  }, [scope]);
  React.useEffect(()=>{ countKept(); }, [countKept]);

  // ── export ───────────────────────────────────────────────────────────────
  const doExport = () => {
    setExporting(true);
    const p = new URLSearchParams();
    Object.entries(scope).forEach(([k,v])=>{ if(v) p.set(k,v); });
    fetch(`/api/v1/logs/export?${p}`, { credentials:"include" })
      .then(async r=>{
        const blob = await r.blob();
        const url  = URL.createObjectURL(blob);
        const a    = document.createElement("a");
        a.href = url;
        a.download = `korechat-logs-${new Date().toISOString().slice(0,10)}.csv`;
        a.click();
        URL.revokeObjectURL(url);
      }).catch(()=>{}).finally(()=>setExporting(false));
  };

  // ── delete all ───────────────────────────────────────────────────────────
  const doDelete = () => {
    fetch("/api/v1/logs", { method:"DELETE", credentials:"include" })
      .then(()=>{ setDeleteConfirm(false); countKept(); }).catch(()=>{});
  };

  // ── save settings ────────────────────────────────────────────────────────
  const saveSettings = () => {
    setSS(true);
    fetch("/api/v1/logs/settings", {
      method:"PATCH", credentials:"include",
      headers:{"Content-Type":"application/json"},
      body: JSON.stringify(settings),
    }).then(r=>r.json()).then(s=>{ setSettings(s); setSettingsMsg("Saved!"); setTimeout(()=>setSettingsMsg(""),2000); })
      .catch(()=>setSettingsMsg("Error saving."))
      .finally(()=>setSS(false));
  };

  // Colour for each kind of event in the "What Gets Logged" legend.
  const typeColor = (type) => {
    switch(type) {
      case "PRIVMSG": return T.text;
      case "NOTICE":  return T.amber||"#d4a72c";
      case "JOIN":    return T.green;
      case "PART":    return T.textFaint;
      case "QUIT":    return T.red||"#e55";
      case "KICK":    return T.red||"#e55";
      case "TOPIC":   return T.accent||T.blue||"#58a6ff";
      case "MODE":    return T.textDim;
      default:        return T.text;
    }
  };

  // ── overlay ───────────────────────────────────────────────────────────────
  return (
    <div style={{position:"fixed",inset:0,zIndex:600,background:"rgba(0,0,0,0.55)",
      display:"flex",alignItems:"center",justifyContent:"center"}}
      onClick={e=>{if(e.target===e.currentTarget)onClose();}}>
      <div style={{background:T.bgSide,borderRadius:10,border:`1px solid ${T.border}`,
        width:"min(900px,95vw)",height:"min(720px,90vh)",display:"flex",flexDirection:"column",
        boxShadow:"0 20px 60px rgba(0,0,0,0.4)",overflow:"hidden"}}>

        {/* Header */}
        <div style={{padding:"16px 20px 0",borderBottom:`1px solid ${T.border}`,flexShrink:0}}>
          <div style={{display:"flex",alignItems:"center",marginBottom:14}}>
            <span style={{...MONO,fontSize:16,fontWeight:700,color:T.textBright}}>⚙ User Settings</span>
            <button onClick={onClose} style={{marginLeft:"auto",background:"transparent",
              border:"none",color:T.textFaint,fontSize:19,cursor:"pointer",padding:"0 4px",lineHeight:1}}>×</button>
          </div>
          <div style={{display:"flex",gap:0}}>
            {[["profile","Profile"],["themes","Themes"],["logs","Logs"],["notifications","Notifications"],["appearance","Appearance"]].map(([id,label])=>(
              <button key={id} onClick={()=>setTab(id)}
                style={{...MONO,fontSize:13,padding:"7px 16px",border:"none",cursor:"pointer",
                  borderBottom: tab===id ? `2px solid ${T.accent||T.blue||"#58a6ff"}` : "2px solid transparent",
                  background:"transparent",
                  color: tab===id ? T.textBright : T.textFaint,
                  fontWeight: tab===id ? 700 : 400}}>
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Body */}
        <div style={{flex:1,overflow:"hidden",display:"flex",flexDirection:"column"}}>

          {/* ── Profile tab ── */}
          {tab==="profile"&&currentUser&&(
            <div style={{flex:1,overflowY:"auto",padding:"24px 28px"}}>
              <div style={{maxWidth:480}}>

                {/* Current user info card */}
                <div style={{display:"flex",alignItems:"center",gap:14,marginBottom:20,
                  padding:14,borderRadius:8,background:T.bg,border:`1px solid ${T.borderFaint}`}}>
                  <div style={{position:"relative"}}>
                    {preview
                      ? <img src={preview} alt="avatar"
                          style={{width:52,height:52,borderRadius:"50%",objectFit:"cover",
                            border:`2px solid ${T.accent}44`}}/>
                      : <Avatar nick={currentUser.username} size={52}/>
                    }
                  </div>
                  <div>
                    <div style={{fontWeight:700,fontSize:16,color:T.textBright}}>{currentUser.display_name||currentUser.username}</div>
                    <div style={{...MONO,fontSize:12,color:T.textFaint}}>@{currentUser.username}</div>
                    <div style={{...MONO,fontSize:11,marginTop:2,
                      background:currentUser.role==="admin"?T.amberBg:"transparent",
                      border:`1px solid ${currentUser.role==="admin"?T.amber:T.borderFaint}`,
                      borderRadius:3,padding:"1px 5px",display:"inline-block",
                      color:currentUser.role==="admin"?T.amber:T.textFaint}}>
                      {currentUser.role}
                    </div>
                  </div>
                </div>

                {/* Profile sub-tabs */}
                <div style={{display:"flex",gap:8,marginBottom:18}}>
                  {[["avatar","Avatar"],["password","Password"],["data","Data"],["account","Account"]].map(([id,label])=>(
                    <button key={id} style={{...MONO,padding:"7px 16px",fontSize:13,cursor:"pointer",borderRadius:5,
                      background:profileTab===id?T.accentBg2:"transparent",
                      border:`1px solid ${profileTab===id?T.accent:T.borderFaint}`,
                      color:profileTab===id?T.accent:T.textDim}}
                      onClick={()=>{ setProfileTab(id); if(id==="password") setPwOk(false); if(id==="account"){setDelConfirm(false);setDelErr("");setDelPw("");} }}>
                      {label}
                    </button>
                  ))}
                </div>

                {/* Avatar sub-tab */}
                {profileTab==="avatar"&&(
                  <div>
                    <input type="file" accept="image/jpeg,image/png,image/gif,image/webp"
                      ref={fileRef} style={{display:"none"}} onChange={handleFileChange}/>
                    <div style={{display:"flex",gap:12,alignItems:"center",marginBottom:14}}>
                      <div style={{width:72,height:72,borderRadius:8,overflow:"hidden",flexShrink:0,
                        background:T.bg,border:`1px solid ${T.border}`,display:"flex",
                        alignItems:"center",justifyContent:"center"}}>
                        {preview
                          ? <img src={preview} alt="preview" style={{width:"100%",height:"100%",objectFit:"cover"}}/>
                          : <span style={{fontSize:12,color:T.textFaint,...MONO}}>No avatar</span>
                        }
                      </div>
                      <div style={{flex:1}}>
                        <button onClick={()=>fileRef.current.click()}
                          style={{...IS,cursor:"pointer",textAlign:"left",marginBottom:6,
                            color:file?T.text:T.textDim}}>
                          {file ? file.name : "Choose image…"}
                        </button>
                        <div style={{fontSize:12,color:T.textFaint,...MONO}}>JPEG, PNG, GIF, or WebP · max 4 MB</div>
                      </div>
                    </div>
                    {uploadErr&&<div style={{background:T.redBg,border:`1px solid ${T.redBorder}`,
                      borderRadius:5,padding:"7px 10px",color:T.red,fontSize:13,marginBottom:10,...MONO}}>{uploadErr}</div>}
                    <button onClick={handleUpload} disabled={!file||uploading}
                      style={{...MONO,width:"100%",padding:"9px 0",borderRadius:5,fontSize:14,
                        cursor:(!file||uploading)?"default":"pointer",fontWeight:700,
                        background:(!file||uploading)?T.bg:T.accentBg2,
                        border:`1px solid ${(!file||uploading)?T.border:T.accent}`,
                        color:(!file||uploading)?T.textFaint:T.accent,opacity:uploading?0.6:1}}>
                      {uploading?"Uploading…":"Save Avatar"}
                    </button>
                  </div>
                )}

                {/* Password sub-tab */}
                {profileTab==="password"&&currentUser.auth_source==="ldap"&&(
                  <div style={{display:"flex",flexDirection:"column",gap:12}}>
                    <div data-testid="directory-password" style={{background:T.bg,border:`1px solid ${T.border}`,borderRadius:8,
                      padding:"14px 16px",fontSize:14,color:T.textDim,lineHeight:1.6}}>
                      You sign in with your organisation's directory account, so your password is kept and changed there,
                      not in KoreChat.
                    </div>
                    <PasskeySettings T={T} MONO={MONO}/>
                  </div>
                )}
                {profileTab==="password"&&currentUser.auth_source!=="ldap"&&(
                  <div style={{display:"flex",flexDirection:"column",gap:12}}>
                    <div><label style={LS}>Current Password</label>
                      <input type="password" value={curPw} onChange={e=>setCurPw(e.target.value)}
                        style={IS} autoComplete="current-password"/></div>
                    <div><label style={LS}>New Password</label>
                      <input type="password" value={newPw} onChange={e=>{setNewPw(e.target.value);setPwOk(false);}}
                        style={IS} autoComplete="new-password"/></div>
                    <div><label style={LS}>Confirm New Password</label>
                      <input type="password" value={newPw2} onChange={e=>{setNewPw2(e.target.value);setPwOk(false);}}
                        style={IS} autoComplete="new-password"
                        onKeyDown={e=>e.key==="Enter"&&handlePassword()}/></div>
                    {pwErr&&<div style={{background:T.redBg,border:`1px solid ${T.redBorder}`,
                      borderRadius:5,padding:"7px 10px",color:T.red,fontSize:13,...MONO}}>{pwErr}</div>}
                    {pwOk&&<div style={{background:T.greenBg,border:`1px solid ${T.green}`,
                      borderRadius:5,padding:"7px 10px",color:T.green,fontSize:13,...MONO}}>
                      ✓ Password updated successfully</div>}
                    <button onClick={handlePassword} disabled={!curPw||!newPw||!newPw2||pwSaving}
                      style={{...MONO,width:"100%",padding:"9px 0",borderRadius:5,fontSize:14,
                        cursor:(!curPw||!newPw||!newPw2||pwSaving)?"default":"pointer",fontWeight:700,
                        background:(!curPw||!newPw||!newPw2||pwSaving)?T.bg:T.accentBg2,
                        border:`1px solid ${(!curPw||!newPw||!newPw2||pwSaving)?T.border:T.accent}`,
                        color:(!curPw||!newPw||!newPw2||pwSaving)?T.textFaint:T.accent,
                        opacity:pwSaving?0.6:1}}>
                      {pwSaving?"Saving…":"Change Password"}
                    </button>
                    <PasskeySettings T={T} MONO={MONO}/>
                    <DirectoryMove T={T} MONO={MONO}/>
                  </div>
                )}

                {/* Data sub-tab */}
                {profileTab==="data"&&(
                  <div style={{display:"flex",flexDirection:"column",gap:12}}>
                    <div style={{fontSize:13,color:T.textDim,...MONO,lineHeight:1.6}}>
                      Download a zip archive of all your data to read it, or make a backup below that can be restored here or on another server.
                    </div>
                    <button onClick={handleExportData} disabled={dataExporting}
                      style={{...MONO,width:"100%",padding:"9px 0",borderRadius:5,fontSize:14,
                        cursor:dataExporting?"default":"pointer",fontWeight:700,
                        background:dataExporting?T.bg:T.accentBg2,
                        border:`1px solid ${dataExporting?T.border:T.accent}`,
                        color:dataExporting?T.textFaint:T.accent,opacity:dataExporting?0.6:1}}>
                      {dataExporting?"Exporting…":"⬇ Export My Data"}
                    </button>
                    <BackupPanel scope="user" T={T} MONO={MONO}/>
                  </div>
                )}

                {/* Account sub-tab */}
                {profileTab==="account"&&(
                  <div style={{display:"flex",flexDirection:"column",gap:12}}>
                    <div style={{padding:12,borderRadius:6,background:T.redBg,border:`1px solid ${T.redBorder}`}}>
                      <div style={{...MONO,fontWeight:700,fontSize:13,color:T.red,marginBottom:6}}>Delete Account</div>
                      <div style={{fontSize:13,color:T.textDim,...MONO,lineHeight:1.6,marginBottom:10}}>
                        This permanently deletes your account, all IRC network configs, and all message logs. This cannot be undone.
                      </div>
                      {!delConfirm ? (
                        <button onClick={()=>setDelConfirm(true)}
                          style={{...MONO,width:"100%",padding:"8px 0",borderRadius:5,fontSize:13,
                            cursor:"pointer",fontWeight:700,
                            background:"transparent",border:`1px solid ${T.redBorder}`,color:T.red}}>
                          Delete My Account…
                        </button>
                      ) : (
                        <div style={{display:"flex",flexDirection:"column",gap:8}}>
                          <label style={LS}>{currentUser.auth_source==="ldap"?"Confirm your directory password":"Confirm your password"}</label>
                          <input type="password" value={delPw} onChange={e=>{setDelPw(e.target.value);setDelErr("");}}
                            style={IS} autoComplete="current-password"
                            onKeyDown={e=>e.key==="Enter"&&handleDeleteAccount()}
                            placeholder="Enter password to confirm"/>
                          {delErr&&<div style={{background:T.redBg,border:`1px solid ${T.redBorder}`,
                            borderRadius:5,padding:"7px 10px",color:T.red,fontSize:13,...MONO}}>{delErr}</div>}
                          <div style={{display:"flex",gap:8}}>
                            <button onClick={()=>{setDelConfirm(false);setDelPw("");setDelErr("");}}
                              style={{...MONO,flex:1,padding:"8px 0",borderRadius:5,fontSize:13,cursor:"pointer",
                                background:"transparent",border:`1px solid ${T.border}`,color:T.textDim}}>
                              Cancel
                            </button>
                            <button onClick={handleDeleteAccount} disabled={!delPw||deleting}
                              style={{...MONO,flex:1,padding:"8px 0",borderRadius:5,fontSize:13,fontWeight:700,
                                cursor:(!delPw||deleting)?"default":"pointer",
                                background:T.redBg,border:`1px solid ${T.redBorder}`,
                                color:T.red,opacity:deleting?0.6:1}}>
                              {deleting?"Deleting…":"Confirm Delete"}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                    <button onClick={onLogout}
                      style={{...MONO,width:"100%",padding:"8px 0",borderRadius:5,fontSize:13,
                        cursor:"pointer",fontWeight:700,
                        background:"transparent",border:`1px solid ${T.border}`,color:T.textDim}}
                      onMouseEnter={e=>{e.currentTarget.style.borderColor=T.red;e.currentTarget.style.color=T.red;}}
                      onMouseLeave={e=>{e.currentTarget.style.borderColor=T.border;e.currentTarget.style.color=T.textDim;}}>
                      ⏏ Sign Out
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ── Themes tab ── */}
          {tab==="themes"&&(
            <div style={{flex:1,overflowY:"auto",padding:"24px 28px"}}>
              <div style={{marginBottom:16}}>
                <div style={{fontSize:15,fontWeight:700,color:T.textBright,marginBottom:4}}>Choose Theme</div>
                <div style={{fontSize:13,color:T.textFaint}}>Select a color scheme for KoreChat</div>
              </div>
              <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(280px,1fr))",gap:12}}>
                {Object.values(THEMES).map(t => {
                  const P = {
                    dark:       { bg:"#080f1e", bgSide:"#090e1c", bgPanel:"#0d1629", border:"#1e2d4a", text:"#c8d8f0", textDim:"#7a9cc0", accent:"#7eb8f7", green:"#7ef7d0", amber:"#f7d07e", red:"#f7a07e", nick1:"#7eb8f7", nick2:"#7ef7d0", nick3:"#f7a07e" },
                    light:      { bg:"#f0f4fa", bgSide:"#e4ecf7", bgPanel:"#ffffff", border:"#d0daea", text:"#1a2740", textDim:"#4a6080", accent:"#2563eb", green:"#059669", amber:"#d97706", red:"#dc2626", nick1:"#2563eb", nick2:"#059669", nick3:"#dc2626" },
                    sepia:      { bg:"#f4ecd8", bgSide:"#eee3cb", bgPanel:"#faf4e4", border:"#d6c7a1", text:"#3b2e1c", textDim:"#5f4e34", accent:"#8a4f12", green:"#426620", amber:"#7f5600", red:"#a3321a", nick1:"#8a4f12", nick2:"#426620", nick3:"#a3321a" },
                    newmorning: { bg:"#303e4a", bgSide:"#28333d", bgPanel:"#242a33", border:"#28333d", text:"#f3f3f3", textDim:"#b7c5d1", accent:"#77abd9", green:"#97ea70", amber:"#f39c12", red:"#f92772", nick1:"#77abd9", nick2:"#97ea70", nick3:"#f39c12" },
                    solarized:  { bg:"#002b36", bgSide:"#073642", bgPanel:"#073642", border:"#586e7520", text:"#839496", textDim:"#657b83", accent:"#268bd2", green:"#859900", amber:"#b58900", red:"#dc322f", nick1:"#268bd2", nick2:"#859900", nick3:"#b58900" },
                    dracula:    { bg:"#282a36", bgSide:"#21222c", bgPanel:"#1e1f29", border:"#44475a40", text:"#f8f8f2", textDim:"#6272a4", accent:"#bd93f9", green:"#50fa7b", amber:"#ffb86c", red:"#ff5555", nick1:"#bd93f9", nick2:"#50fa7b", nick3:"#ff5555" },
                  }[t.name] || { bg:"#080f1e", bgSide:"#090e1c", bgPanel:"#0d1629", border:"#1e2d4a", text:"#c8d8f0", textDim:"#7a9cc0", accent:"#7eb8f7", green:"#7ef7d0", amber:"#f7d07e", red:"#f7a07e", nick1:"#7eb8f7", nick2:"#7ef7d0", nick3:"#f7a07e" };
                  const active = theme === t.name;
                  return (
                    <div key={t.name} onClick={()=>onSelectTheme?.(t.name)}
                      style={{borderRadius:8,overflow:"hidden",cursor:"pointer",
                        border:`2px solid ${active ? T.accent : T.borderFaint}`,
                        boxShadow: active ? `0 0 0 1px ${T.accent}40` : "none",
                        transition:"border-color 0.15s,box-shadow 0.15s"}}
                      onMouseEnter={e=>{ if(!active) e.currentTarget.style.borderColor=T.borderMid; }}
                      onMouseLeave={e=>{ e.currentTarget.style.borderColor=active?T.accent:T.borderFaint; }}>

                      {/* Mini IRC preview */}
                      <div style={{display:"flex",height:110,background:P.bg,fontSize:11,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>
                        <div style={{width:88,background:P.bgSide,borderRight:`1px solid ${P.border}`,padding:"6px 0",flexShrink:0}}>
                          <div style={{padding:"2px 8px",fontSize:10,color:P.textDim,marginBottom:3,letterSpacing:"0.08em"}}>NETWORKS</div>
                          <div style={{padding:"3px 8px",background:P.accent+"22",borderLeft:`2px solid ${P.accent}`,color:P.accent,fontSize:10}}>● Ameth</div>
                          <div style={{padding:"3px 8px",color:P.textDim,fontSize:10,marginTop:1}}>○ Libera</div>
                          <div style={{padding:"2px 8px",fontSize:10,color:P.textDim,marginTop:4,letterSpacing:"0.08em"}}>CHANNELS</div>
                          <div style={{padding:"3px 8px",background:P.accent+"15",color:P.text,fontSize:10}}># general</div>
                          <div style={{padding:"3px 8px",color:P.textDim,fontSize:10}}># random</div>
                        </div>
                        <div style={{flex:1,padding:"6px 8px",display:"flex",flexDirection:"column",gap:4,overflow:"hidden"}}>
                          <div style={{display:"flex",gap:4,alignItems:"baseline"}}>
                            <span style={{color:P.textDim,fontSize:9}}>12:34</span>
                            <span style={{color:P.nick1,fontWeight:600,fontSize:10}}>eerok</span>
                            <span style={{color:P.text,fontSize:10,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>hey, this theme looks great</span>
                          </div>
                          <div style={{display:"flex",gap:4,alignItems:"baseline"}}>
                            <span style={{color:P.textDim,fontSize:9}}>12:35</span>
                            <span style={{color:P.nick2,fontWeight:600,fontSize:10}}>alice</span>
                            <span style={{color:P.text,fontSize:10}}>agreed! very clean 👍</span>
                          </div>
                          <div style={{display:"flex",gap:4,alignItems:"baseline"}}>
                            <span style={{color:P.textDim,fontSize:9}}>12:35</span>
                            <span style={{color:P.nick3,fontWeight:600,fontSize:10}}>bob</span>
                            <span style={{color:P.text,fontSize:10,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>the colors work perfectly</span>
                          </div>
                          <div style={{marginTop:"auto",background:P.bgPanel,borderRadius:4,
                            border:`1px solid ${P.border}`,padding:"2px 6px",
                            color:P.textDim,fontSize:10}}>
                            Message #general...
                          </div>
                        </div>
                      </div>

                      {/* Label row */}
                      <div style={{background:T.bgPanel,padding:"8px 10px",
                        display:"flex",alignItems:"center",justifyContent:"space-between",
                        borderTop:`1px solid ${T.borderFaint}`}}>
                        <span style={{fontSize:13,fontWeight:active?700:500,
                          color:active?T.accent:T.text,fontFamily:"'Inter',sans-serif"}}>
                          {t.label}
                        </span>
                        {active
                          ? <span style={{fontSize:11,color:T.accent,fontWeight:600}}>✓ Active</span>
                          : <span style={{fontSize:11,color:T.textFaint}}>Click to apply</span>
                        }
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ── Logs tab ── */}
          {tab==="logs"&&(
            <div style={{flex:1,overflowY:"auto",padding:"24px 28px"}}>
              <div style={{maxWidth:520,display:"flex",flexDirection:"column",gap:20}}>

                <div style={{background:T.bg,borderRadius:8,border:`1px solid ${T.border}`,padding:"16px 18px"}}>
                  <div style={{...MONO,fontSize:14,fontWeight:700,color:T.textBright,marginBottom:4}}>Find something in your logs</div>
                  <div style={{fontSize:13,color:T.textFaint,lineHeight:1.5,marginBottom:12}}>
                    Search reads like the channel did, with names, times and the surrounding conversation.
                    Turn on Advanced there for the raw details.
                  </div>
                  <button onClick={onOpenSearch}
                    style={{...MONO,padding:"7px 16px",borderRadius:5,border:"none",background:T.accent||"#238636",
                      color:"#fff",fontSize:13,cursor:"pointer"}}>🔍 Open search</button>
                </div>

                <div style={{background:T.bg,borderRadius:8,border:`1px solid ${T.border}`,padding:"16px 18px"}}>
                  <div style={{...MONO,fontSize:14,fontWeight:700,color:T.textBright,marginBottom:4}}>Export</div>
                  <div style={{fontSize:13,color:T.textFaint,lineHeight:1.5,marginBottom:12}}>
                    Download your saved messages as a spreadsheet (CSV). Leave everything blank to export all of it.
                  </div>
                  <div style={{display:"flex",flexWrap:"wrap",gap:10,alignItems:"flex-end"}}>
                    <div style={{display:"flex",flexDirection:"column",gap:3}}>
                      <label htmlFor="log-net" style={{...MONO,fontSize:11,color:T.textFaint}}>NETWORK</label>
                      <select id="log-net" value={scope.network_id} onChange={e=>setScope(f=>({...f,network_id:e.target.value}))}
                        style={{...IS,width:160,padding:"5px 8px"}}>
                        <option value="">All networks</option>
                        {logNets.map(n=>(<option key={n.id} value={n.id}>{n.name}</option>))}
                      </select>
                    </div>
                    <div style={{display:"flex",flexDirection:"column",gap:3}}>
                      <label htmlFor="log-from" style={{...MONO,fontSize:11,color:T.textFaint}}>FROM</label>
                      <input id="log-from" type="date" value={scope.date_from} onChange={e=>setScope(f=>({...f,date_from:e.target.value}))} style={{...IS,width:140}}/>
                    </div>
                    <div style={{display:"flex",flexDirection:"column",gap:3}}>
                      <label htmlFor="log-to" style={{...MONO,fontSize:11,color:T.textFaint}}>TO</label>
                      <input id="log-to" type="date" value={scope.date_to} onChange={e=>setScope(f=>({...f,date_to:e.target.value}))} style={{...IS,width:140}}/>
                    </div>
                    <button onClick={doExport} disabled={exporting}
                      style={{...MONO,fontSize:13,padding:"7px 14px",borderRadius:5,border:`1px solid ${T.greenBorder||T.border}`,
                        background:T.greenBg||"transparent",color:T.green||"#3fb950",cursor:"pointer"}}>
                      {exporting?"Exporting…":"⬇ Export CSV"}
                    </button>
                  </div>
                  <div data-testid="kept-count" style={{marginTop:10,fontSize:13,color:T.textFaint}}>
                    {saved===null?"":`${saved.toLocaleString()} message${saved===1?"":"s"} will be exported.`}
                  </div>
                </div>

                <div style={{background:T.bg,borderRadius:8,border:`1px solid ${T.border}`,padding:"16px 18px"}}>
                  <div style={{...MONO,fontSize:14,fontWeight:700,color:T.textBright,marginBottom:4}}>Clear logs</div>
                  <div style={{fontSize:13,color:T.textFaint,lineHeight:1.5,marginBottom:12}}>
                    Permanently deletes every saved message on every network. Export first if you want a copy.
                    To delete automatically after a time, use the Logs tab.
                  </div>
                  {!deleteConfirm?(
                    <button onClick={()=>setDeleteConfirm(true)}
                      style={{...MONO,fontSize:13,padding:"7px 14px",borderRadius:5,border:`1px solid ${T.border}`,
                        background:"transparent",color:T.red||"#f85149",cursor:"pointer"}}>🗑 Clear all logs</button>
                  ):(
                    <div style={{display:"flex",gap:8,alignItems:"center"}}>
                      <span style={{...MONO,fontSize:13,color:T.red||"#f85149"}}>Delete all logs?</span>
                      <button onClick={doDelete}
                        style={{...MONO,fontSize:13,padding:"6px 12px",borderRadius:4,border:`1px solid ${T.red||"#f85149"}`,
                          background:"transparent",color:T.red||"#f85149",cursor:"pointer"}}>Yes, delete</button>
                      <button onClick={()=>setDeleteConfirm(false)}
                        style={{...MONO,fontSize:13,padding:"6px 12px",borderRadius:4,border:`1px solid ${T.border}`,
                          background:"transparent",color:T.textFaint,cursor:"pointer"}}>Cancel</button>
                    </div>
                  )}
                </div>

              <div style={{...MONO,fontSize:12,color:T.textFaint,textTransform:"uppercase",letterSpacing:"0.05em",
                borderTop:`1px solid ${T.border}`,paddingTop:16}}>Logging settings</div>
              {!settings ? (
                <div style={{color:T.textFaint,...MONO,fontSize:14}}>Loading…</div>
              ) : (
                <div style={{display:"flex",flexDirection:"column",gap:20}}>

                  {/* Enable/disable toggle */}
                  <div style={{background:T.bg,borderRadius:8,border:`1px solid ${T.border}`,
                    padding:"16px 18px"}}>
                    <div style={{display:"flex",alignItems:"center",justifyContent:"space-between"}}>
                      <div>
                        <div style={{...MONO,fontSize:14,fontWeight:700,color:T.textBright,
                          marginBottom:4}}>Enable Logging</div>
                        <div style={{fontSize:13,color:T.textFaint,lineHeight:1.5}}>
                          When enabled, IRC messages are saved to your personal log history.
                        </div>
                      </div>
                      <button
                        onClick={()=>setSettings(s=>({...s,enabled:!s.enabled}))}
                        style={{...MONO,flexShrink:0,marginLeft:16,padding:"5px 16px",
                          borderRadius:20,border:"none",cursor:"pointer",fontSize:13,
                          fontWeight:700,
                          background: settings.enabled ? (T.green||"#3fb950") : T.border,
                          color: settings.enabled ? "#fff" : T.textFaint}}>
                        {settings.enabled ? "ON" : "OFF"}
                      </button>
                    </div>
                  </div>

                  {/* Retention */}
                  <div style={{background:T.bg,borderRadius:8,border:`1px solid ${T.border}`,
                    padding:"16px 18px",opacity:settings.enabled?1:0.5}}>
                    <div style={{...MONO,fontSize:14,fontWeight:700,color:T.textBright,marginBottom:4}}>
                      Log Retention
                    </div>
                    <div style={{fontSize:13,color:T.textFaint,lineHeight:1.5,marginBottom:14}}>
                      Logs older than this many days are automatically deleted.
                      Set to <strong style={{color:T.text}}>0</strong> to keep logs forever.
                    </div>
                    <div style={{display:"flex",alignItems:"center",gap:12}}>
                      <input
                        type="number" min="0" max="3650"
                        disabled={!settings.enabled}
                        value={settings.retention_days}
                        onChange={e=>setSettings(s=>({...s,retention_days:parseInt(e.target.value)||0}))}
                        style={{...IS,width:100,textAlign:"right"}}
                      />
                      <span style={{fontSize:14,color:T.textFaint}}>days</span>
                      {settings.retention_days===0&&(
                        <span style={{...MONO,fontSize:12,color:T.amber||"#d4a72c",
                          background:(T.amber||"#d4a72c")+"18",borderRadius:4,padding:"2px 8px"}}>
                          keep forever
                        </span>
                      )}
                    </div>
                    {settings.retention_days > 0 && (
                      <div style={{marginTop:10,fontSize:13,color:T.textFaint}}>
                        Logs older than <strong style={{color:T.text}}>{settings.retention_days} days</strong> will be
                        automatically purged daily.
                      </div>
                    )}
                  </div>

                  {/* What gets logged */}
                  <div style={{background:T.bg,borderRadius:8,border:`1px solid ${T.border}`,
                    padding:"16px 18px"}}>
                    <div style={{...MONO,fontSize:14,fontWeight:700,color:T.textBright,marginBottom:10}}>
                      What Gets Logged
                    </div>
                    {[
                      ["PRIVMSG","Channel and direct messages"],
                      ["NOTICE","Server and user notices"],
                      ["JOIN / PART / QUIT","Join, leave, and quit events"],
                      ["KICK","Kick events"],
                      ["TOPIC","Topic changes"],
                      ["MODE","Mode changes"],
                    ].map(([type,desc])=>(
                      <div key={type} style={{display:"flex",alignItems:"center",
                        gap:10,marginBottom:7}}>
                        <span style={{...MONO,fontSize:11,fontWeight:700,
                          color:typeColor(type.split(" ")[0]),
                          background:typeColor(type.split(" ")[0])+"18",
                          borderRadius:3,padding:"1px 6px",minWidth:60,textAlign:"center"}}>
                          {type}
                        </span>
                        <span style={{fontSize:13,color:T.textFaint}}>{desc}</span>
                      </div>
                    ))}
                  </div>

                  {/* Save button */}
                  <div style={{display:"flex",alignItems:"center",gap:12}}>
                    <button onClick={saveSettings} disabled={settingsSaving}
                      style={{...MONO,padding:"8px 20px",borderRadius:6,border:"none",
                        background:T.accent||T.blue||"#238636",color:"#fff",
                        fontSize:14,fontWeight:700,cursor:"pointer"}}>
                      {settingsSaving ? "Saving…" : "Save Settings"}
                    </button>
                    {settingsMsg&&(
                      <span style={{fontSize:13,color:T.green||"#3fb950"}}>{settingsMsg}</span>
                    )}
                  </div>
                </div>
              )}
              </div>
            </div>
          )}

          {/* ── Appearance tab ── */}
          {tab==="appearance"&&(
            <div style={{flex:1,overflowY:"auto",padding:"24px 28px"}}>
              <div style={{maxWidth:440,display:"flex",flexDirection:"column",gap:20}}>
                <div style={{background:T.bg,borderRadius:8,border:`1px solid ${T.border}`,padding:"16px 18px"}}>
                  <div style={{...MONO,fontSize:14,fontWeight:700,color:T.textBright,marginBottom:4}}>
                    Sidebar Display
                  </div>
                  <div style={{fontSize:13,color:T.textFaint,lineHeight:1.5,marginBottom:14}}>
                    Adjust how sidebar items are displayed.
                  </div>
                  <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",
                    padding:"8px 0",borderTop:`1px solid ${T.borderFaint}`}}>
                    <div>
                      <div style={{fontSize:14,color:T.text,fontWeight:500}}>Compact Mode</div>
                      <div style={{fontSize:12,color:T.textFaint,marginTop:2}}>
                        Reduce font size and padding to fit more items without scrolling
                      </div>
                    </div>
                    <button
                      onClick={()=>setCompactMode(m=>!m)}
                      style={{...MONO,flexShrink:0,marginLeft:16,padding:"4px 14px",
                        borderRadius:20,border:"none",cursor:"pointer",
                        fontSize:12,fontWeight:700,
                        background:compactMode?T.green:T.border,
                        color:compactMode?"#fff":T.textFaint}}>
                      {compactMode?"ON":"OFF"}
                    </button>
                  </div>
                  <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginTop:14}}>
                    <div>
                      <div style={{fontSize:14,color:T.text,fontWeight:500}}>Message text size</div>
                      <div style={{fontSize:12,color:T.textDim,marginTop:2}}>
                        Size of chat text in channels and direct messages
                      </div>
                    </div>
                    <div style={{display:"flex",gap:4,flexShrink:0,marginLeft:16}}>
                      {["small","medium","large"].map(k=>(
                        <button key={k} onClick={()=>setMsgSize(k)}
                          style={{...MONO,padding:"4px 12px",borderRadius:16,border:"none",cursor:"pointer",
                            fontSize:12,fontWeight:700,textTransform:"capitalize",
                            background:msgSize===k?T.accent:T.border,color:msgSize===k?T.bg:T.textDim}}>{k}</button>
                      ))}
                    </div>
                  </div>
                </div>
                <div style={{background:T.bg,borderRadius:8,border:`1px solid ${T.border}`,padding:"16px 18px"}}>
                  <div style={{...MONO,fontSize:14,fontWeight:700,color:T.textBright,marginBottom:4}}>Typing indicators</div>
                  <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:16,marginTop:10}}>
                    <div>
                      <div style={{fontSize:14,color:T.text,fontWeight:500}}>Let others see when I am typing</div>
                      <div style={{fontSize:12,color:T.textFaint,marginTop:2,lineHeight:1.5}}>
                        Sent only on servers that support it, never for commands or services. You still see when others type.
                      </div>
                    </div>
                    <button onClick={()=>{ setSendTypingEnabled(!sendTyping); setSendTyping(!sendTyping); }}
                      style={{...MONO,flexShrink:0,padding:"4px 14px",borderRadius:20,border:"none",cursor:"pointer",
                        fontSize:12,fontWeight:700,background:sendTyping?T.green:T.border,color:sendTyping?"#fff":T.textFaint}}>
                      {sendTyping?"ON":"OFF"}
                    </button>
                  </div>
                </div>
                <div style={{background:T.bg,borderRadius:8,border:`1px solid ${T.border}`,padding:"16px 18px"}}>
                  <div style={{...MONO,fontSize:14,fontWeight:700,color:T.textBright,marginBottom:4}}>Link previews</div>
                  <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:16,marginTop:10}}>
                    <div>
                      <div style={{fontSize:14,color:T.text,fontWeight:500}}>Show previews and load pictures through the server</div>
                      <div style={{fontSize:12,color:T.textFaint,marginTop:2,lineHeight:1.5}}>
                        The server fetches the page and its picture, so the site never sees your address.
                        Off means no previews and pictures load straight from their sites.
                      </div>
                    </div>
                    <button onClick={()=>{ setPreviewsEnabled(!previews); setPreviews(!previews); }}
                      style={{...MONO,flexShrink:0,padding:"4px 14px",borderRadius:20,border:"none",cursor:"pointer",
                        fontSize:12,fontWeight:700,background:previews?T.green:T.border,color:previews?"#fff":T.textFaint}}>
                      {previews?"ON":"OFF"}
                    </button>
                  </div>
                </div>
                <div style={{background:T.bg,borderRadius:8,border:`1px solid ${T.border}`,padding:"16px 18px"}}>
                  <div style={{...MONO,fontSize:14,fontWeight:700,color:T.textBright,marginBottom:4}}>Typing history</div>
                  <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:16,marginTop:10}}>
                    <div>
                      <div style={{fontSize:14,color:T.text,fontWeight:500}}>Remember what I type to services</div>
                      <div style={{fontSize:12,color:T.textFaint,marginTop:2,lineHeight:1.5}}>
                        Lets the up arrow recall lines sent to NickServ and similar. Passwords and codes are never saved:
                        <code> identify hunter2</code> is kept as <code>identify [hidden]</code>. Off by default.
                      </div>
                    </div>
                    <button onClick={()=>{ setRememberServices(!keepSvc); setKeepSvc(!keepSvc); }}
                      style={{...MONO,flexShrink:0,padding:"4px 14px",borderRadius:20,border:"none",cursor:"pointer",
                        fontSize:12,fontWeight:700,background:keepSvc?T.green:T.border,color:keepSvc?"#fff":T.textFaint}}>
                      {keepSvc?"ON":"OFF"}
                    </button>
                  </div>
                </div>
                <AvatarSharing T={T} MONO={MONO}/>
                <div style={{background:T.bg,borderRadius:8,border:`1px solid ${T.border}`,padding:"16px 18px"}}>
                  <div style={{...MONO,fontSize:14,fontWeight:700,color:T.textBright,marginBottom:4}}>Profile pictures</div>
                  <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:16,marginTop:10}}>
                    <div>
                      <div style={{fontSize:14,color:T.text,fontWeight:500}}>Show pictures from other IRC users</div>
                      <div style={{fontSize:12,color:T.textFaint,marginTop:2,lineHeight:1.5}}>
                        People using other clients can publish a picture on servers that support it. Showing one
                        loads it from the address they chose, so that site can see your connection. Turn this off
                        to see only pictures from this KoreChat instance and the generated letter badges.
                      </div>
                    </div>
                    <button onClick={()=>{ setExternalAvatarsEnabled(!extAvatars); setExtAvatars(!extAvatars); }}
                      style={{...MONO,flexShrink:0,padding:"4px 14px",borderRadius:20,border:"none",cursor:"pointer",
                        fontSize:12,fontWeight:700,background:extAvatars?T.green:T.border,color:extAvatars?"#fff":T.textFaint}}>
                      {extAvatars?"ON":"OFF"}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ── Notifications tab ── */}
          {tab==="notifications"&&(
            <div style={{flex:1,overflowY:"auto",padding:"24px 28px"}}>
              <div style={{maxWidth:440,display:"flex",flexDirection:"column",gap:20}}>
                <InstallApp T={T} MONO={MONO}/>
                <PushSettings T={T} MONO={MONO} notifPrefs={notifPrefs} muted={muted}/>
                {/* ── Do not disturb ── */}
                <div style={{background:T.bg,borderRadius:8,border:`1px solid ${T.border}`,padding:"16px 18px"}}>
                  <div style={{...MONO,fontSize:14,fontWeight:700,color:T.textBright,marginBottom:4}}>Pause notifications</div>
                  <div style={{fontSize:13,color:T.textFaint,lineHeight:1.5,marginBottom:12}}>
                    {pauseNote(notifPrefs)||"Notifications are on. Pause them for a while, or set quiet hours that repeat every day."}
                  </div>
                  <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:14}}>
                    {[["30 minutes",0.5],["1 hour",1],["4 hours",4],["Until tomorrow 8 AM","tomorrow"]].map(([label,h])=>(
                      <button key={label} onClick={()=>saveNotifPrefs({...notifPrefs,dndUntil:pauseUntil(h)})}
                        style={{...MONO,padding:"4px 12px",borderRadius:16,border:"none",cursor:"pointer",fontSize:12,fontWeight:700,background:T.border,color:T.textDim}}>{label}</button>
                    ))}
                    {(notifPrefs.dndUntil||0)>Date.now()&&(
                      <button onClick={()=>saveNotifPrefs({...notifPrefs,dndUntil:0})}
                        style={{...MONO,padding:"4px 12px",borderRadius:16,border:"none",cursor:"pointer",fontSize:12,fontWeight:700,background:T.accent,color:T.bg}}>Resume now</button>
                    )}
                  </div>
                  <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,padding:"8px 0",borderTop:`1px solid ${T.borderFaint}`}}>
                    <div>
                      <div style={{fontSize:14,color:T.text,fontWeight:500}}>Quiet hours</div>
                      <div style={{fontSize:12,color:T.textFaint,marginTop:2}}>No notifications during these hours, every day</div>
                    </div>
                    <button onClick={()=>saveNotifPrefs({...notifPrefs,quiet:{start:"22:00",end:"07:00",...(notifPrefs.quiet||{}),enabled:!notifPrefs.quiet?.enabled}})}
                      style={{...MONO,flexShrink:0,padding:"4px 14px",borderRadius:20,border:"none",cursor:"pointer",fontSize:12,fontWeight:700,
                        background:notifPrefs.quiet?.enabled?T.green:T.border,color:notifPrefs.quiet?.enabled?"#fff":T.textFaint}}>
                      {notifPrefs.quiet?.enabled?"ON":"OFF"}
                    </button>
                  </div>
                  {notifPrefs.quiet?.enabled&&(
                    <div style={{display:"flex",alignItems:"center",gap:8,fontSize:13,color:T.textDim}}>
                      From
                      <input type="time" aria-label="Quiet hours start" value={notifPrefs.quiet.start||"22:00"}
                        onChange={e=>saveNotifPrefs({...notifPrefs,quiet:{...notifPrefs.quiet,start:e.target.value}})}
                        style={{background:T.bgInput,border:`1px solid ${T.border}`,color:T.text,borderRadius:5,padding:"4px 6px"}}/>
                      to
                      <input type="time" aria-label="Quiet hours end" value={notifPrefs.quiet.end||"07:00"}
                        onChange={e=>saveNotifPrefs({...notifPrefs,quiet:{...notifPrefs.quiet,end:e.target.value}})}
                        style={{background:T.bgInput,border:`1px solid ${T.border}`,color:T.text,borderRadius:5,padding:"4px 6px"}}/>
                    </div>
                  )}
                  {notifPrefs.quiet?.enabled&&(
                    <label style={{display:"flex",alignItems:"center",gap:8,fontSize:13,color:T.textDim,marginTop:10}}>
                      <input type="checkbox" checked={!!notifPrefs.quiet.allowDMs}
                        onChange={e=>saveNotifPrefs({...notifPrefs,quiet:{...notifPrefs.quiet,allowDMs:e.target.checked}})}/>
                      Still allow direct messages during quiet hours
                    </label>
                  )}
                  <div style={{borderTop:`1px solid ${T.borderFaint}`,marginTop:12,paddingTop:12}}>
                    <div style={{fontSize:14,color:T.text,fontWeight:500}}>Keywords</div>
                    <div style={{fontSize:12,color:T.textFaint,margin:"2px 0 6px"}}>Words that notify you like a mention, in every channel. Separate them with commas.</div>
                    <input aria-label="Keywords" defaultValue={(notifPrefs.keywords||[]).join(", ")} placeholder="deploy, outage"
                      onBlur={e=>saveNotifPrefs(setGlobalKeywords(notifPrefs,e.target.value.split(",")))}
                      style={{width:"100%",boxSizing:"border-box",background:T.bgInput,border:`1px solid ${T.border}`,color:T.text,borderRadius:5,padding:"6px 8px",fontSize:14}}/>
                  </div>
                  <div style={{fontSize:12,color:T.textFaint,marginTop:12,lineHeight:1.5}}>
                    For one channel, person or network, right-click it in the sidebar and choose Notifications. A channel's setting wins over its network's, which wins over these. Pauses and quiet hours apply on top.
                  </div>
                </div>

                {/* ── Away summary ── */}
                <div style={{background:T.bg,borderRadius:8,border:`1px solid ${T.border}`,padding:"16px 18px"}}>
                  <div style={{...MONO,fontSize:14,fontWeight:700,color:T.textBright,marginBottom:4}}>Summary after you were away</div>
                  <div style={{fontSize:13,color:T.textFaint,lineHeight:1.5,marginBottom:10}}>
                    When you come back after this long, KoreChat lists what you missed: mentions and replies first, then direct messages, then the busiest channels. Muted channels are left out unless they mention you. It also shows after you clear /away.
                  </div>
                  <select aria-label="Show the summary after being away for" defaultValue={awayHours(localStorage.getItem("kc_away_hours"))}
                    onChange={e=>localStorage.setItem("kc_away_hours",e.target.value)}
                    style={{background:T.bgInput,border:`1px solid ${T.border}`,color:T.text,borderRadius:5,padding:"6px 8px",fontSize:14}}>
                    {AWAY_CHOICES.map(([h,label])=><option key={h} value={h}>{label}</option>)}
                  </select>
                </div>

                {/* ── Notifications ── */}
                <div style={{background:T.bg,borderRadius:8,border:`1px solid ${T.border}`,padding:"16px 18px"}}>
                  <div style={{...MONO,fontSize:14,fontWeight:700,color:T.textBright,marginBottom:4}}>
                    Browser Notifications
                  </div>
                  <div style={{fontSize:13,color:T.textFaint,lineHeight:1.5,marginBottom:14}}>
                    Get notified even when the tab is in the background.
                  </div>

                  {/* Permission status + request button */}
                  <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:14,
                    padding:"10px 12px",borderRadius:6,
                    background: notifPerms==="granted"?T.greenBg:notifPerms==="denied"?T.redBg:T.accentBg,
                    border:`1px solid ${notifPerms==="granted"?T.greenBorder:notifPerms==="denied"?T.redBorder:T.accentDim}`}}>
                    <span style={{fontSize:15}}>
                      {notifPerms==="granted"?"🔔":notifPerms==="denied"?"🔕":"🔔"}
                    </span>
                    <div style={{flex:1}}>
                      <div style={{fontSize:13,fontWeight:600,
                        color:notifPerms==="granted"?T.green:notifPerms==="denied"?T.red:T.accent}}>
                        {notifPerms==="granted"?"Notifications enabled"
                          :notifPerms==="denied"?"Notifications blocked by browser"
                          :"Notifications not yet enabled"}

                      </div>
                      {notifPerms==="denied"&&(
                        <div style={{fontSize:12,color:T.textFaint,marginTop:2,lineHeight:1.6}}>
                          {(()=>{
                            if (location.protocol !== "https:") return "Notifications require HTTPS. This page is loaded over HTTP — switch to a secure connection and try again.";
                            const ua = navigator.userAgent;
                            const isIOS = /iPad|iPhone|iPod/.test(ua);
                            const isSafari = /^((?!chrome|android).)*safari/i.test(ua);
                            if (isIOS) return "iOS requires KoreChat to be installed to your home screen (Share → Add to Home Screen) before notifications can be enabled.";
                            if (isSafari) return "In Safari: go to Settings → Privacy → Manage Website Data, search for this site and Remove it, then reload KoreChat and click Enable.";
                            if (/Firefox/.test(ua)) return "In Firefox: click the lock icon or ⚠ in the address bar → Permissions → Notifications → Allow.";
                            if (/Edg/.test(ua)) return "In Edge: click the lock icon in the address bar → Permissions for this site → Notifications → Allow.";
                            return "Click the lock icon in your browser's address bar → Site settings → Notifications → Allow.";
                          })()}
                        </div>
                      )}
                    </div>
                    {notifPerms!=="granted"&&(
                      <button onClick={()=>{
                        if (notifPerms === "denied") {
                          // Safari caches denied in-session even if system settings changed.
                          // A full reload forces it to re-read the real permission.
                          window.location.reload();
                          return;
                        }
                        requestNotifPermission().then(p=>setNotifPerms(p));
                      }} style={{...MONO,padding:"5px 12px",borderRadius:6,border:"none",
                        background:notifPerms==="denied"?T.border:T.accent,
                        color:notifPerms==="denied"?T.textDim:"#fff",
                        fontSize:12,fontWeight:700,cursor:"pointer",flexShrink:0}}>
                        {notifPerms==="denied"?"Reload page":"Enable"}
                      </button>
                    )}
                  </div>

                  {/* Notification toggles */}
                  {[
                    ["mentions","Mentions","Notify when someone says your nick in a channel"],
                    ["dms","Direct Messages","Notify when you receive a private message"],
                    ["onlyWhenHidden","Only when tab is hidden","Skip notifications when KoreChat is the active tab"],
                  ].map(([key, label, desc])=>(
                    <div key={key} style={{display:"flex",alignItems:"center",
                      justifyContent:"space-between",padding:"8px 0",
                      borderTop:`1px solid ${T.borderFaint}`}}>
                      <div>
                        <div style={{fontSize:14,color:T.text,fontWeight:500}}>{label}</div>
                        <div style={{fontSize:12,color:T.textFaint,marginTop:2}}>{desc}</div>
                      </div>
                      <button
                        disabled={notifPerms!=="granted"}
                        onClick={()=>saveNotifPrefs({...notifPrefs,[key]:notifPrefs[key]===false?true:!(notifPrefs[key]??true)})}
                        style={{...MONO,flexShrink:0,marginLeft:16,padding:"4px 14px",
                          borderRadius:20,border:"none",cursor:notifPerms==="granted"?"pointer":"not-allowed",
                          fontSize:12,fontWeight:700,opacity:notifPerms==="granted"?1:0.4,
                          background:(notifPrefs[key]??true)?T.green:T.border,
                          color:(notifPrefs[key]??true)?"#fff":T.textFaint}}>
                        {(notifPrefs[key]??true)?"ON":"OFF"}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

        </div>
      </div>
    </div>
  );
}
