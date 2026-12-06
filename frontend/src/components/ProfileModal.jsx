import React from "react";
import { useTheme } from "../theme.jsx";
import { API } from "../api.js";
import { Avatar, _avatarCache } from "./Avatar.jsx";

// ─── Profile modal ────────────────────────────────────────────────────────────
export function ProfileModal({ currentUser, onClose, onUpdated, onLogout }) {
  const T = useTheme();
  const MONO = { fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif" };
  const IS = { width:"100%", padding:"8px 10px", borderRadius:5, fontSize:14,
    background:T.bgPanel, border:`1px solid ${T.border}`, color:T.text,
    fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif", outline:"none", boxSizing:"border-box" };
  const LS = { display:"block", fontSize:12, color:T.textDim, marginBottom:4,
    ...MONO, textTransform:"uppercase", letterSpacing:"0.05em" };

  const [tab, setTab]               = React.useState("avatar"); // "avatar" | "password" | "data"
  const [preview, setPreview]       = React.useState(currentUser.avatar_url || null);
  const [file, setFile]             = React.useState(null);
  const [uploading, setUploading]   = React.useState(false);
  const [uploadErr, setUploadErr]   = React.useState("");
  const [curPw, setCurPw]           = React.useState("");
  const [newPw, setNewPw]           = React.useState("");
  const [newPw2, setNewPw2]         = React.useState("");
  const [pwSaving, setPwSaving]     = React.useState(false);
  const [pwErr, setPwErr]           = React.useState("");
  const [pwOk, setPwOk]             = React.useState(false);
  const [exporting, setExporting]   = React.useState(false);
  const [delPw, setDelPw]           = React.useState("");
  const [deleting, setDeleting]     = React.useState(false);
  const [delErr, setDelErr]         = React.useState("");
  const [delConfirm, setDelConfirm] = React.useState(false);
  const fileRef = React.useRef();

  const handleExportData = () => {
    setExporting(true);
    fetch("/api/v1/export/user-data", { credentials: "include" })
      .then(async r => {
        const blob = await r.blob();
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = `korechat-export-${new Date().toISOString().slice(0,10)}.zip`;
        a.click();
        URL.revokeObjectURL(a.href);
      })
      .catch(() => {})
      .finally(() => setExporting(false));
  };

  const handleDeleteAccount = async () => {
    setDelErr(""); setDeleting(true);
    try {
      const r = await fetch("/api/v1/profile", {
        method: "DELETE",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: delPw }),
      });
      if (r.status === 204) { onLogout?.(); return; }
      const data = await r.json().catch(() => ({}));
      setDelErr(data.error || "Failed to delete account");
    } catch(e) { setDelErr(String(e)); }
    finally { setDeleting(false); }
  };

  const handleFileChange = e => {
    const f = e.target.files[0];
    if (!f) return;
    setFile(f);
    setPreview(URL.createObjectURL(f));
    setUploadErr("");
  };

  const handleUpload = async () => {
    if (!file) return;
    setUploading(true); setUploadErr("");
    try {
      const updated = await API.uploadAvatar(file);
      if (updated.error) { setUploadErr(updated.error); return; }
      // Bust the avatar cache for this user's nick
      delete _avatarCache[currentUser.username];
      onUpdated(updated);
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
      setCurPw(""); setNewPw(""); setNewPw2("");
      setPwOk(true);
      onUpdated(updated);
    } catch(e) { setPwErr(String(e)); }
    finally { setPwSaving(false); }
  };

  const tabStyle = active => ({
    ...MONO, padding:"7px 16px", fontSize:13, cursor:"pointer", borderRadius:5,
    background: active ? T.accentBg2 : "transparent",
    border: `1px solid ${active ? T.accent : T.borderFaint}`,
    color: active ? T.accent : T.textDim,
  });

  return (
    <div style={{position:"fixed",inset:0,background:"#00000088",zIndex:400,
      display:"flex",alignItems:"center",justifyContent:"center"}}
      onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div style={{background:T.bgPanel,border:`1px solid ${T.border}`,borderRadius:10,
        width:420,padding:24,boxShadow:"0 8px 40px #0008"}}>

        {/* Header */}
        <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:20}}>
          <span style={{...MONO,fontWeight:700,fontSize:16,color:T.textBright}}>👤 My Profile</span>
          <button onClick={onClose} style={{background:"none",border:"none",color:T.textDim,
            fontSize:19,cursor:"pointer",padding:"0 4px"}}>✕</button>
        </div>

        {/* Current user info */}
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

        {/* Tabs */}
        <div style={{display:"flex",gap:8,marginBottom:18}}>
          <button style={tabStyle(tab==="avatar")} onClick={()=>setTab("avatar")}>Avatar</button>
          <button style={tabStyle(tab==="password")} onClick={()=>{setTab("password");setPwOk(false);}}>Password</button>
          <button style={tabStyle(tab==="data")} onClick={()=>setTab("data")}>Data</button>
          <button style={tabStyle(tab==="account")} onClick={()=>{setTab("account");setDelConfirm(false);setDelErr("");setDelPw("");}}>Account</button>
        </div>

        {/* Avatar tab */}
        {tab==="avatar" && (
          <div>
            <input type="file" accept="image/jpeg,image/png,image/gif,image/webp"
              ref={fileRef} style={{display:"none"}} onChange={handleFileChange}/>
            <div style={{display:"flex",gap:12,alignItems:"center",marginBottom:14}}>
              <div style={{width:72,height:72,borderRadius:8,overflow:"hidden",flexShrink:0,
                background:T.bg,border:`1px solid ${T.border}`,display:"flex",
                alignItems:"center",justifyContent:"center"}}>
                {preview
                  ? <img src={preview} alt="preview"
                      style={{width:"100%",height:"100%",objectFit:"cover"}}/>
                  : <span style={{fontSize:12,color:T.textFaint,...MONO}}>No avatar</span>
                }
              </div>
              <div style={{flex:1}}>
                <button onClick={()=>fileRef.current.click()}
                  style={{...IS,cursor:"pointer",textAlign:"left",marginBottom:6,
                    color:file?T.text:T.textDim}}>
                  {file ? file.name : "Choose image…"}
                </button>
                <div style={{fontSize:12,color:T.textFaint,...MONO}}>
                  JPEG, PNG, GIF, or WebP · max 4 MB
                </div>
              </div>
            </div>
            {uploadErr&&<div style={{background:T.redBg,border:`1px solid ${T.redBorder}`,
              borderRadius:5,padding:"7px 10px",color:T.red,fontSize:13,marginBottom:10,...MONO}}>
              {uploadErr}</div>}
            <button onClick={handleUpload} disabled={!file||uploading}
              style={{...MONO,width:"100%",padding:"9px 0",borderRadius:5,fontSize:14,
                cursor:(!file||uploading)?"default":"pointer",fontWeight:700,
                background:(!file||uploading)?T.bg:T.accentBg2,
                border:`1px solid ${(!file||uploading)?T.border:T.accent}`,
                color:(!file||uploading)?T.textFaint:T.accent,
                opacity:uploading?0.6:1}}>
              {uploading ? "Uploading…" : "Save Avatar"}
            </button>
          </div>
        )}

        {/* Data export tab */}
        {tab==="data" && (
          <div style={{display:"flex",flexDirection:"column",gap:12}}>
            <div style={{fontSize:13,color:T.textDim,...MONO,lineHeight:1.6}}>
              Download a zip archive of all your data: profile info, network configurations, and message logs.
            </div>
            <button onClick={handleExportData} disabled={exporting}
              style={{...MONO,width:"100%",padding:"9px 0",borderRadius:5,fontSize:14,
                cursor:exporting?"default":"pointer",fontWeight:700,
                background:exporting?T.bg:T.accentBg2,
                border:`1px solid ${exporting?T.border:T.accent}`,
                color:exporting?T.textFaint:T.accent,
                opacity:exporting?0.6:1}}>
              {exporting ? "Exporting…" : "⬇ Export My Data"}
            </button>
          </div>
        )}

        {/* Account tab */}
        {tab==="account" && (
          <div style={{display:"flex",flexDirection:"column",gap:12}}>
            <div style={{padding:12,borderRadius:6,background:T.redBg,border:`1px solid ${T.redBorder}`}}>
              <div style={{...MONO,fontWeight:700,fontSize:13,color:T.red,marginBottom:6}}>
                Delete Account
              </div>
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
                  <label style={LS}>Confirm your password</label>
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
                      {deleting ? "Deleting…" : "Confirm Delete"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Password tab */}
        {tab==="password" && (
          <div style={{display:"flex",flexDirection:"column",gap:12}}>
            <div>
              <label style={LS}>Current Password</label>
              <input type="password" value={curPw} onChange={e=>setCurPw(e.target.value)}
                style={IS} autoComplete="current-password"/>
            </div>
            <div>
              <label style={LS}>New Password</label>
              <input type="password" value={newPw} onChange={e=>{setNewPw(e.target.value);setPwOk(false);}}
                style={IS} autoComplete="new-password"/>
            </div>
            <div>
              <label style={LS}>Confirm New Password</label>
              <input type="password" value={newPw2} onChange={e=>{setNewPw2(e.target.value);setPwOk(false);}}
                style={IS} autoComplete="new-password"
                onKeyDown={e=>e.key==="Enter"&&handlePassword()}/>
            </div>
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
              {pwSaving ? "Saving…" : "Change Password"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
