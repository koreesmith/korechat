import React from "react";
import { useTheme } from "../theme.jsx";

// ─── Image Lightbox Modal ─────────────────────────────────────────────────────
export function ImageModal({ url, onClose }) {
  const T = useTheme();
  React.useEffect(() => {
    const onKey = e => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div onClick={onClose}
      style={{position:"fixed",inset:0,background:"#000000cc",zIndex:400,
        display:"flex",alignItems:"center",justifyContent:"center"}}>
      <button onClick={onClose}
        style={{position:"fixed",top:16,left:16,zIndex:401,background:"#00000099",
          border:"2px solid #ffffff44",borderRadius:"50%",color:"#fff",
          fontSize:22,lineHeight:1,width:44,height:44,cursor:"pointer",
          display:"flex",alignItems:"center",justifyContent:"center",
          backdropFilter:"blur(4px)",WebkitBackdropFilter:"blur(4px)"}}>
        ✕
      </button>
      <img src={url} alt="" onClick={e=>e.stopPropagation()}
        style={{maxWidth:"95vw",maxHeight:"90dvh",borderRadius:8,
          boxShadow:"0 8px 60px #000c",objectFit:"contain"}}/>
    </div>
  );
}

// ─── Link Safety Modal ────────────────────────────────────────────────────────
export function LinkSafetyModal({ url, onConfirm, onCancel, T }) {
  const overlay = { position:"fixed",inset:0,background:"#00000099",zIndex:300,
    display:"flex",alignItems:"center",justifyContent:"center" };
  const box = { background:T.bgPanel,border:`1px solid ${T.border}`,borderRadius:10,
    width:480,padding:24,boxShadow:"0 8px 40px #0008",maxWidth:"calc(100vw - 32px)" };
  const truncated = url.length > 80 ? url.slice(0, 77) + "…" : url;
  return (
    <div style={overlay} onClick={e=>e.target===e.currentTarget&&onCancel()}>
      <div style={box}>
        <div style={{fontWeight:700,fontSize:16,color:T.textBright,marginBottom:12,
          fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>
          Open external link?
        </div>
        <div style={{fontSize:13,color:T.textDim,marginBottom:8,
          fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>You are about to open:</div>
        <div style={{background:T.bg,border:`1px solid ${T.border}`,borderRadius:6,
          padding:"8px 12px",marginBottom:20,wordBreak:"break-all",
          fontSize:14,color:T.accent||T.textBright,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>
          {truncated}
        </div>
        <div style={{display:"flex",gap:10,justifyContent:"flex-end"}}>
          <button onClick={onCancel} style={{background:"none",border:`1px solid ${T.border}`,
            borderRadius:6,padding:"6px 16px",color:T.textDim,fontSize:14,cursor:"pointer",
            fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>
            Cancel
          </button>
          <button onClick={onConfirm} style={{background:T.accent||"#7eb8f7",border:"none",
            borderRadius:6,padding:"6px 16px",color:T.bg||"#080f1e",fontSize:14,
            fontWeight:700,cursor:"pointer",fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>
            Open
          </button>
        </div>
      </div>
    </div>
  );
}
