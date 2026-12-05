import { useEffect, useState } from "react";
import { useTheme } from "../theme.jsx";
import { AuthAPI } from "../api.js";
import { nickColor } from "../helpers.jsx";

// ─── Admin Panel ──────────────────────────────────────────────────────────────
export function AdminPanel({ currentUser, onBack, theme, toggleTheme }) {
  const T=useTheme();
  const [users,     setUsers]     = useState([]);
  const [err,       setErr]       = useState("");
  const [showAdd,   setShowAdd]   = useState(false);
  const [editUser,  setEditUser]  = useState(null);
  const [busy,      setBusy]      = useState(false);

  const MONO = {fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"};

  useEffect(() => {
    AuthAPI.listUsers().then(setUsers).catch(e=>setErr(e.message));
  }, []);

  const reload = () => AuthAPI.listUsers().then(setUsers).catch(e=>setErr(e.message));

  const deleteUser = async (id) => {
    if (!confirm("Delete this user? Their networks will also be deleted.")) return;
    await AuthAPI.deleteUser(id);
    reload();
  };

  return (
    <div style={{minHeight:"100dvh",background:T.bg,color:T.text,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>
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
            <div style={{fontSize:21,fontWeight:800,color:"#e8f4ff"}}>User Management</div>
            <div style={{fontSize:13,color:"#ffffff35",marginTop:3}}>{users.length} user{users.length!==1?"s":""}</div>
          </div>
          <button onClick={()=>setShowAdd(true)}
            style={{...MONO,background:"#7eb8f7",border:"none",borderRadius:7,color:"#0a1628",
              fontWeight:700,padding:"8px 18px",fontSize:14,cursor:"pointer"}}>
            + Add User
          </button>
        </div>

        {err && <div style={{background:T.redBg,border:`1px solid ${T.redBorder}`,borderRadius:6,
          padding:"9px 12px",fontSize:15,color:T.red,marginBottom:16}}>{err}</div>}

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
                </div>
                <div style={{fontSize:13,color:T.textFaint,marginTop:1}}>@{u.username}</div>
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

export function UserFormModal({ user, onClose, onSave, busy }) {
  const T=useTheme();
  const isEdit = !!user;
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
    if (form.password && form.password !== form.password2) { setErr("Passwords do not match."); return; }
    const body = { display_name: form.display_name, role: form.role };
    if (!isEdit) body.username = form.username;
    if (form.password) body.password = form.password;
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
            <div><label style={LS}>{isEdit?"New Password (leave blank to keep)":"Password *"}</label><input type="password" value={form.password} onChange={set("password")} style={IS} /></div>
            <div><label style={LS}>Confirm Password</label><input type="password" value={form.password2} onChange={set("password2")} style={IS} onKeyDown={e=>e.key==="Enter"&&submit()} /></div>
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
