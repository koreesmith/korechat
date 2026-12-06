import { useEffect, useState } from "react";
import { useTheme } from "../theme.jsx";
import { AuthAPI, PasskeyAPI } from "../api.js";
import { supported } from "../passkeys.js";
import { signInWithPasskey } from "../passkeyFlow.js";

// ─── Setup Wizard ─────────────────────────────────────────────────────────────
export function SetupPage({ onDone }) {
  const T=useTheme();
  const [form, setForm] = useState({ username:"", password:"", password2:"", display_name:"" });
  const [err,  setErr]  = useState("");
  const [busy, setBusy] = useState(false);
  const set = k => e => setForm(f=>({...f,[k]:e.target.value}));

  const IS = {background:T.bg,border:`1px solid ${T.border}`,borderRadius:6,
    color:T.text,padding:"10px 12px",fontSize:16,outline:"none",width:"100%",boxSizing:"border-box"};
  const LS = {display:"block",fontSize:12,color:T.textMono,marginBottom:6,
    fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",textTransform:"uppercase",letterSpacing:"0.07em"};

  const submit = async () => {
    setErr("");
    if (!form.username.trim()) { setErr("Username is required."); return; }
    if (form.password.length < 8) { setErr("Password must be at least 8 characters."); return; }
    if (form.password !== form.password2) { setErr("Passwords do not match."); return; }
    setBusy(true);
    try {
      const res = await AuthAPI.setupCreate({
        username: form.username.trim(),
        password: form.password,
        display_name: form.display_name.trim() || form.username.trim(),
      });
      if (res.error) { setErr(res.error); return; }
      onDone(res);
    } catch(e) { setErr("Setup failed: "+e.message); }
    finally { setBusy(false); }
  };

  return (
    <div style={{minHeight:"100dvh",background:T.bg,display:"flex",alignItems:"center",justifyContent:"center",padding:20}}>
      <div style={{width:"100%",maxWidth:440}}>
        <div style={{textAlign:"center",marginBottom:32}}>
          <div style={{width:56,height:56,borderRadius:16,background:"linear-gradient(135deg,#7eb8f7,#7ef7d0)",
            display:"flex",alignItems:"center",justifyContent:"center",fontSize:29,fontWeight:900,
            color:"#0a1628",margin:"0 auto 16px",fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>K</div>
          <div style={{fontSize:23,fontWeight:800,color:T.textBright,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>Welcome to KoreChat</div>
          <div style={{fontSize:14,color:T.textFaint,marginTop:6}}>Create the first admin account to get started</div>
        </div>

        <div style={{background:T.bgPanel,border:`1px solid ${T.accentDim}`,borderRadius:12,padding:"28px 28px 24px",
          boxShadow:"0 24px 64px #00000060"}}>
          {err && <div style={{background:T.redBg,border:`1px solid ${T.redBorder}`,borderRadius:6,
            padding:"9px 12px",fontSize:15,color:T.red,marginBottom:16}}>{err}</div>}

          <div style={{display:"flex",flexDirection:"column",gap:16}}>
            <div>
              <label style={LS}>Username</label>
              <input value={form.username} onChange={set("username")} style={IS} placeholder="admin"
                onKeyDown={e=>e.key==="Enter"&&submit()} autoFocus />
            </div>
            <div>
              <label style={LS}>Display Name <span style={{opacity:0.4}}>(optional)</span></label>
              <input value={form.display_name} onChange={set("display_name")} style={IS} placeholder="Admin" />
            </div>
            <div>
              <label style={LS}>Password</label>
              <input type="password" value={form.password} onChange={set("password")} style={IS} placeholder="Min 8 characters" />
            </div>
            <div>
              <label style={LS}>Confirm Password</label>
              <input type="password" value={form.password2} onChange={set("password2")} style={IS}
                onKeyDown={e=>e.key==="Enter"&&submit()} />
            </div>
          </div>

          <button onClick={submit} disabled={busy}
            style={{width:"100%",marginTop:24,padding:"12px 0",background:"linear-gradient(135deg,#7eb8f7,#7ef7d0)",
              border:"none",borderRadius:8,color:"#0a1628",fontWeight:800,fontSize:16,cursor:busy?"wait":"pointer",
              fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",opacity:busy?0.7:1}}>
            {busy?"Creating…":"Create Admin Account"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Login Page ───────────────────────────────────────────────────────────────
export function LoginPage({ onLogin }) {
  const T=useTheme();
  const [form, setForm] = useState({ username:"", password:"" });
  const [err,  setErr]  = useState("");
  const [busy, setBusy] = useState(false);
  const set = k => e => setForm(f=>({...f,[k]:e.target.value}));

  const IS = {background:T.bg,border:`1px solid ${T.border}`,borderRadius:6,
    color:T.text,padding:"10px 12px",fontSize:16,outline:"none",width:"100%",boxSizing:"border-box"};
  const LS = {display:"block",fontSize:12,color:T.textMono,marginBottom:6,
    fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",textTransform:"uppercase",letterSpacing:"0.07em"};

  // Passkeys are offered when the server has them set up and this browser can use them.
  const [passkeys, setPasskeys] = useState(false);
  useEffect(() => { if (supported()) PasskeyAPI.available().then(setPasskeys); }, []);
  const usePasskey = async () => {
    setErr(""); setBusy(true);
    try {
      const res = await signInWithPasskey();
      if (res.error) { setErr(res.error); return; }
      onLogin(res);
    } catch(e) { setErr(e.message); }
    finally { setBusy(false); }
  };

  const submit = async () => {
    setErr("");
    if (!form.username || !form.password) { setErr("Username and password are required."); return; }
    setBusy(true);
    try {
      const res = await AuthAPI.login({ username:form.username, password:form.password });
      if (res.error) { setErr(res.error); return; }
      onLogin(res);
    } catch(e) { setErr("Login failed: "+e.message); }
    finally { setBusy(false); }
  };

  return (
    <div style={{minHeight:"100dvh",background:T.bg,display:"flex",alignItems:"center",justifyContent:"center",padding:20}}>
      <div style={{width:"100%",maxWidth:380}}>
        <div style={{textAlign:"center",marginBottom:32}}>
          <div style={{width:56,height:56,borderRadius:16,background:"linear-gradient(135deg,#7eb8f7,#7ef7d0)",
            display:"flex",alignItems:"center",justifyContent:"center",fontSize:29,fontWeight:900,
            color:"#0a1628",margin:"0 auto 16px",fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>K</div>
          <div style={{fontSize:23,fontWeight:800,color:T.textBright,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>KoreChat</div>
          <div style={{fontSize:14,color:T.textFaint,marginTop:6}}>Sign in to your account</div>
        </div>

        <div style={{background:T.bgPanel,border:`1px solid ${T.accentDim}`,borderRadius:12,padding:"28px 28px 24px",
          boxShadow:"0 24px 64px #00000060"}}>
          {err && <div style={{background:T.redBg,border:`1px solid ${T.redBorder}`,borderRadius:6,
            padding:"9px 12px",fontSize:15,color:T.red,marginBottom:16}}>{err}</div>}

          <div style={{display:"flex",flexDirection:"column",gap:16}}>
            <div>
              <label style={LS}>Username</label>
              <input value={form.username} onChange={set("username")} style={IS} placeholder="your username"
                onKeyDown={e=>e.key==="Enter"&&submit()} autoFocus />
            </div>
            <div>
              <label style={LS}>Password</label>
              <input type="password" value={form.password} onChange={set("password")} style={IS}
                onKeyDown={e=>e.key==="Enter"&&submit()} />
            </div>
          </div>

          <button onClick={submit} disabled={busy}
            style={{width:"100%",marginTop:24,padding:"12px 0",background:"linear-gradient(135deg,#7eb8f7,#7ef7d0)",
              border:"none",borderRadius:8,color:"#0a1628",fontWeight:800,fontSize:16,cursor:busy?"wait":"pointer",
              fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",opacity:busy?0.7:1}}>
            {busy?"Signing in…":"Sign In"}
          </button>
          {passkeys && (
            <button onClick={usePasskey} disabled={busy} data-testid="passkey-signin"
              style={{width:"100%",marginTop:12,padding:"11px 0",background:"transparent",border:`1px solid ${T.accentDim}`,
                borderRadius:8,color:T.accent,fontWeight:700,fontSize:15,cursor:busy?"wait":"pointer",
                fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",opacity:busy?0.7:1}}>
              Sign in with a passkey
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
