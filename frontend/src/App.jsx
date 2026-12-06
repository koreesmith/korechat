import { disablePush } from "./push.js";
import { useEffect, useState } from "react";
import { THEMES, ThemeCtx } from "./theme.jsx";
import { AuthAPI } from "./api.js";
import { LoginPage, SetupPage } from "./pages/AuthPages.jsx";
import { KoreChat } from "./KoreChat.jsx";
import { AdminPanel } from "./pages/AdminPanel.jsx";
import { UpdateBanner } from "./components/UpdateBanner.jsx";
import { MoveBanner } from "./components/DirectoryMove.jsx";

// ─── Root App ─────────────────────────────────────────────────────────────────
// Handles the top-level routing: setup → login → chat (+ admin panel)
export default function App() {
  // "loading" | "setup" | "login" | "chat" | "admin"
  const [view,    setView]    = useState("loading");
  const [me,      setMe]      = useState(null);
  // Theme lives here at the root so Login/Setup/Admin all share it
  const [theme, setTheme] = useState(() => localStorage.getItem("kc_theme") || "dark");
  const T = THEMES[theme] || THEMES.dark;

  // Save theme to server (fire-and-forget) and localStorage
  const persistTheme = (t) => {
    localStorage.setItem("kc_theme", t);
    fetch("/api/v1/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ theme: t }),
      credentials: "include",
    }).catch(() => {}); // best-effort; localStorage is the fallback
  };

  // Cycle through all available themes
  const toggleTheme = () => {
    const keys = Object.keys(THEMES);
    const next = keys[(keys.indexOf(theme) + 1) % keys.length];
    setTheme(next);
    persistTheme(next);
  };

  // Keep body background in sync with theme (affects the area behind the app)
  useEffect(() => {
    document.body.style.background = T.bg;
  }, [T.bg]);

  useEffect(() => {
    (async () => {
      try {
        const { needed } = await AuthAPI.setup();
        if (needed) { setView("setup"); return; }
        const user = await AuthAPI.me();
        setMe(user);
        // Use server-stored theme if available, fall back to localStorage
        if (user.theme && THEMES[user.theme]) {
          setTheme(user.theme);
          localStorage.setItem("kc_theme", user.theme);
        }
        setView("chat");
      } catch {
        setView("login");
      }
    })();
  }, []);

  const handleLogout = async () => {
    await disablePush(); // this device stops receiving push for the account that is signing out
    await AuthAPI.logout();
    setMe(null);
    setView("login");
  };

  if (view==="loading") return null;

  // Auth pages get a simple themed wrapper with a toggle button in the corner
  const AuthWrapper = ({children}) => (
    <ThemeCtx.Provider value={T}>
      <div style={{position:"relative",minHeight:"100dvh",background:T.bg}}>
        <button onClick={toggleTheme} title={`Switch to ${theme==="dark"?"light":"dark"} theme`}
          style={{position:"fixed",top:14,right:14,background:T.accentBg,border:`1px solid ${T.accentDim}`,
            borderRadius:6,color:T.accent,fontSize:16,cursor:"pointer",padding:"5px 9px",
            fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",zIndex:10}}>
          {T.label}
        </button>
        {children}
        <UpdateBanner T={T}/>
      </div>
    </ThemeCtx.Provider>
  );

  if (view==="setup") return <AuthWrapper><SetupPage onDone={u=>{setMe(u);setView("chat");}}/></AuthWrapper>;
  if (view==="login") return <AuthWrapper><LoginPage onLogin={u=>{setMe(u);setView("chat");}}/></AuthWrapper>;

  // KoreChat is always mounted once authenticated so IRC connections persist.
  // AdminPanel overlays on top rather than replacing KoreChat, preventing remount/reconnect.
  return (
    <ThemeCtx.Provider value={T}>
      <div style={{position:"relative",width:"100%",height:"100%",overflow:"hidden"}}>
        <KoreChat currentUser={me} onLogout={handleLogout} onAdmin={()=>setView("admin")}
          appTheme={theme} appToggleTheme={toggleTheme} appSetTheme={t=>{setTheme(t);persistTheme(t);}}/>
        {view==="admin" && (
          <div style={{position:"fixed",inset:0,zIndex:500,background:T.bg}}>
            <AdminPanel currentUser={me} onBack={()=>setView("chat")} theme={theme} toggleTheme={toggleTheme}/>
          </div>
        )}
        <UpdateBanner T={T}/>
        <MoveBanner T={T} MONO={{fontFamily:"inherit"}} me={me}/>
      </div>
    </ThemeCtx.Provider>
  );
}
