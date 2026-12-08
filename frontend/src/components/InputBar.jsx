import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CMDS } from "../commands.js";
import { useTheme } from "../theme.jsx";
import { API } from "../api.js";
import { MAX_DIRECT_LINES, splitLines, commandLines, caretOnFirstLine, caretOnLastLine } from "../composer.js";
import { createTypingSender, sendTypingEnabled, typingText, useTypers } from "../typing.js";
import { dragHasFiles, pickAttachment, sizeText } from "../attach.js";
import { EmojiPicker } from "./EmojiPicker.jsx";
import { ScheduleMenu } from "./ScheduleMenu.jsx";
import { scheduleParts } from "../schedule.js";
import { toIrc, toggleStyle, activeStyles, marksToIrc, stripMarks, deleteRange } from "../ircFormat.js";
import { applyEmoji, insertAt, loadEmoji, rememberEmoji, replaceShortcodes, searchEmoji, shortcodeAt } from "../emoji.js";
import { navigate, pushEntry, mergeEntries, isSensitiveInput, redactInput, rememberServices } from "../history.js";

// ─── Input bar ────────────────────────────────────────────────────────────────
export const SNIPPET_LANGS = [
  ["","Plain text"],["javascript","JavaScript"],["typescript","TypeScript"],
  ["python","Python"],["go","Go"],["rust","Rust"],["java","Java"],
  ["c","C"],["cpp","C++"],["html","HTML"],["css","CSS"],
  ["json","JSON"],["bash","Bash/Shell"],["sql","SQL"],["yaml","YAML"],
];

// One look for every button in the row above the box. Big enough to tap.
const toolBtn = off => ({ background:"transparent", border:"none", color:"inherit", cursor:off?"default":"pointer",
  borderRadius:6, padding:"4px 8px", minHeight:40, minWidth:40, display:"inline-flex", alignItems:"center", justifyContent:"center",
  opacity:off?0.4:0.8, flexShrink:0 });

export function InputBar({ onSend, onPhotoUpload, onCodeUpload, label, nick, disabled, netId, target, replyTo, onCancelReply, onTyping, networkNames, canSchedule }) {
  const [val,        setVal]      = useState("");
  // Sent lines per window, newest first. Loaded from the server the first
  // time a window is shown, so recall survives reloads and restarts.
  const histRef   = useRef({});
  const loadedRef = useRef({});
  const navRef    = useRef({ idx:-1, draft:"" });
  const winKey    = netId ? netId+"::"+(target||"").toLowerCase() : "";
  const [suggest,    setSuggest]  = useState([]);
  const [emojiIndex, setEmojiIndex] = useState(null);
  const [emojiOpen,  setEmojiOpen]  = useState(false);
  const [emojiSug,   setEmojiSug]   = useState(null); // { start, items }
  const [emojiIdx,   setEmojiIdx]   = useState(0);
  const needEmoji = () => { if (!emojiIndex) loadEmoji().then(setEmojiIndex).catch(() => {}); };
  // Put the caret back after the text changes under it.
  const placeCaret = pos => requestAnimationFrame(() => { const el = inputRef.current; if (el) { el.focus(); el.setSelectionRange(pos, pos); } });
  // Switch bold, italic or strikethrough on or off at the caret, or for the
  // selection. The box holds an invisible character at each switch, and which
  // buttons look pressed is worked out from the ones before the caret.
  const [caret, setCaret] = useState(0);
  const lit = activeStyles(val, caret);
  const style = name => {
    const el = inputRef.current;
    if (!el) return;
    const r = toggleStyle(val, el.selectionStart, el.selectionEnd, name);
    setVal(r.text); setCaret(r.start);
    wantSel.current = { start: r.start, end: r.end };
  };
  // The caret goes back as soon as the new text is in the box, before the next key can land.
  const wantSel = useRef(null);
  useLayoutEffect(() => {
    const el = inputRef.current, w = wantSel.current;
    if (!el || !w) return;
    wantSel.current = null;
    el.focus(); el.setSelectionRange(w.start, w.end);
  }, [val]);
  const chooseEmoji = char => {
    const el = inputRef.current;
    const caret = el ? el.selectionStart : val.length;
    const r = emojiSug ? applyEmoji(val, caret, emojiSug.start, char) : insertAt(val, caret, char);
    setVal(r.text); setEmojiSug(null); rememberEmoji(char); placeCaret(r.caret);
  };
  const updateEmojiSug = (text, caret) => {
    const sc = shortcodeAt(text, caret);
    if (!sc) { setEmojiSug(null); return; }
    if (!emojiIndex) { needEmoji(); return; }
    const items = searchEmoji(emojiIndex, sc.query, 8);
    setEmojiSug(items.length ? { start: sc.start, items } : null);
    setEmojiIdx(0);
  };
  const [sugIdx,     setSugIdx]   = useState(0);
  // Tells others when this person is typing, if the server allows and they have not turned it off.
  const typingCb = useRef(null);
  typingCb.current = onTyping;
  const typingSender = useMemo(() => createTypingSender({
    send: s => { if (typingCb.current && sendTypingEnabled()) typingCb.current(s); },
  }), [winKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => typingSender.stop(), [typingSender]);
  const typers = useTypers(netId, target).filter(n => n.toLowerCase() !== (nick || "").toLowerCase());
  useEffect(() => { if (replyTo) inputRef.current?.focus(); }, [replyTo]);
  const [uploading,  setUploading]= useState(false);
  const [attachment, setAttachment] = useState(null); // { file, url, extra }
  const [attachNote, setAttachNote] = useState("");
  const [dragging,   setDragging]   = useState(false);
  const [pending,    setPending]  = useState(null); // lines awaiting confirmation
  const [codeModal,  setCodeModal]= useState(false);
  const [codeText,   setCodeText] = useState("");
  const [codeLang,   setCodeLang] = useState("");
  const inputRef  = useRef(null);
  const photoRef  = useRef(null);

  useEffect(() => { inputRef.current?.focus(); }, [label]);

  useEffect(() => {
    navRef.current = { idx:-1, draft:"" };
    if (!winKey || loadedRef.current[winKey]) return;
    API.getInputHistory(netId, target).then(list => {
      if (!Array.isArray(list)) return;
      loadedRef.current[winKey] = true;
      histRef.current[winKey] = mergeEntries(histRef.current[winKey] || [], list);
    }).catch(() => {});
  }, [winKey]);

  const updateSuggest = v => {
    if (v.startsWith("/")) {
      const q = v.toLowerCase();
      setSuggest(Object.keys(CMDS).filter(c => c.startsWith(q) && c !== q));
    } else {
      setSuggest([]);
    }
    setSugIdx(0);
  };

  // Grow with the text, up to about eight lines, then scroll.
  const LINE_H = 24, MAX_H = LINE_H * 8;
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, MAX_H) + "px";
    el.style.overflowY = el.scrollHeight > MAX_H ? "auto" : "hidden";
  }, [val]);

  // Pictures pasted or dropped anywhere on the page wait here for a look first.
  const takeFiles = files => {
    const r = pickAttachment(files);
    if (r.error !== undefined && !r.file) { setAttachNote(r.error); return; }
    setAttachNote(r.extra ? `${r.extra} other file${r.extra === 1 ? " was" : "s were"} left out. Only the first picture is sent.` : "");
    setAttachment(prev => { if (prev) URL.revokeObjectURL(prev.url); return { file: r.file, url: URL.createObjectURL(r.file) }; });
    inputRef.current?.focus();
  };
  const dropAttachment = () => setAttachment(prev => { if (prev) URL.revokeObjectURL(prev.url); return null; });
  const sendAttachment = async () => {
    if (!attachment || !onPhotoUpload) return;
    const { file } = attachment;
    dropAttachment(); setAttachNote("");
    setUploading(true);
    try { await onPhotoUpload(file); } finally { setUploading(false); }
  };
  useEffect(() => {
    if (!onPhotoUpload || disabled) return;
    let depth = 0;
    const enter = e => { if (dragHasFiles(e)) { depth++; setDragging(true); } };
    const over  = e => { if (dragHasFiles(e)) e.preventDefault(); };
    const leave = e => { if (dragHasFiles(e) && --depth <= 0) { depth = 0; setDragging(false); } };
    const drop  = e => { if (!dragHasFiles(e)) return; e.preventDefault(); depth = 0; setDragging(false); takeFiles(e.dataTransfer.files); };
    window.addEventListener("dragenter", enter); window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave); window.addEventListener("drop", drop);
    return () => { window.removeEventListener("dragenter", enter); window.removeEventListener("dragover", over); window.removeEventListener("dragleave", leave); window.removeEventListener("drop", drop); };
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const sendLine = v => {
    typingSender.stop();
    // :tada: written out in full is sent as the emoji, except in commands.
    const plain = !v.startsWith("/") || /^\/me\s/i.test(v);
    onSend(plain ? toIrc(marksToIrc(emojiIndex ? replaceShortcodes(v, emojiIndex) : v)) : stripMarks(v));
    if (winKey) {
      const secret = isSensitiveInput(target, v);
      if (!secret || rememberServices()) {
        // A line for a services bot is hidden here, so a password never even
        // reaches the history request.
        const kept = secret ? redactInput(v) : v;
        histRef.current[winKey] = pushEntry(histRef.current[winKey] || [], kept);
        API.addInputHistory(netId, target, kept, secret).catch(() => {});
      }
    }
  };
  // What the box holds, ready to be stored for later: one plain line or a /me.
  const composeScheduled = () => {
    const lines = splitLines(val).filter(l => stripMarks(l).trim() !== "");
    if (lines.length === 0) return { error: "Write a message first." };
    if (lines.length > 1) return { error: "Schedule one line at a time." };
    const p = scheduleParts(stripMarks(lines[0]).trim() === "" ? "" : lines[0].trim());
    if (p.error) return p;
    const text = toIrc(marksToIrc(emojiIndex ? replaceShortcodes(p.text, emojiIndex) : p.text));
    return { text, action: p.action };
  };
  const clearBox = () => {
    navRef.current = { idx:-1, draft:"" };
    setVal(""); setSuggest([]); setPending(null);
  };
  const submit = () => {
    if (disabled) return;
    const lines = splitLines(val).filter(l => stripMarks(l).trim() !== "");
    if (lines.length === 0) return;
    // One line is sent straight away. Several lines become separate
    // messages (IRC has no multi-line message), so ask first.
    if (lines.length > 1) { setPending(lines); return; }
    sendLine(lines[0].trim());
    clearBox();
  };
  const confirmPending = () => {
    if (!pending || pending.length > MAX_DIRECT_LINES) return;
    pending.forEach(l => sendLine(l));
    clearBox();
  };
  const sendPendingAsCode = async () => {
    const code = pending.join("\n");
    clearBox();
    setUploading(true);
    try { await onCodeUpload(code, ""); } finally { setUploading(false); }
  };

  const handlePhoto = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !onPhotoUpload) return;
    setUploading(true);
    try { await onPhotoUpload(file); }
    finally { setUploading(false); }
  };

  const submitCode = async () => {
    const code = codeText.trim();
    if (!code || !onCodeUpload) return;
    setCodeModal(false); setCodeText(""); setCodeLang("");
    setUploading(true);
    try { await onCodeUpload(code, codeLang); }
    finally { setUploading(false); }
  };

  const T=useTheme();
  return (
    <div className="kc-inputbar" style={{position:"relative",padding:"10px 14px calc(12px + var(--kc-safe-b, env(safe-area-inset-bottom, 0px)))",borderTop:`1px solid ${T.borderMid}`,background:T.bgInputWrap,flexShrink:0}}>
      {typers.length>0&&(
        <div aria-live="polite" data-testid="typing" style={{position:"absolute",top:-20,left:18,fontSize:12,color:T.textFaint,fontStyle:"italic",pointerEvents:"none"}}>
          {typingText(typers)}
        </div>
      )}
      {codeModal&&(
        <div style={{position:"fixed",inset:0,background:"#00000088",zIndex:300,display:"flex",
          alignItems:"center",justifyContent:"center"}}
          onClick={e=>e.target===e.currentTarget&&setCodeModal(false)}>
          <div style={{background:T.bgPanel,border:`1px solid ${T.border}`,borderRadius:10,
            width:560,maxWidth:"calc(100vw - 32px)",padding:20,boxShadow:"0 8px 40px #0008"}}>
            <div style={{fontWeight:700,fontSize:15,color:T.textBright,marginBottom:12}}>Paste code block</div>
            <select value={codeLang} onChange={e=>setCodeLang(e.target.value)}
              style={{marginBottom:8,background:T.bgInput,border:`1px solid ${T.border}`,
                color:T.text,borderRadius:5,padding:"5px 8px",fontSize:14,width:"100%",
                fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>
              {SNIPPET_LANGS.map(([v,l])=><option key={v} value={v}>{l}</option>)}
            </select>
            <textarea value={codeText} onChange={e=>setCodeText(e.target.value)}
              onKeyDown={e=>{ if(e.key==="Escape") setCodeModal(false); }}
              placeholder="Paste your code here…"
              autoFocus
              style={{width:"100%",height:220,background:T.bg,border:`1px solid ${T.border}`,
                color:T.text,borderRadius:5,padding:"10px 12px",fontSize:14,resize:"vertical",
                fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",lineHeight:1.5,boxSizing:"border-box"}}/>
            <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:10}}>
              <button onClick={()=>setCodeModal(false)}
                style={{background:"none",border:`1px solid ${T.border}`,color:T.textDim,
                  borderRadius:5,padding:"6px 16px",cursor:"pointer",fontSize:14}}>Cancel</button>
              <button onClick={submitCode} disabled={!codeText.trim()}
                style={{background:T.accent,border:"none",color:"#0a1628",fontWeight:700,
                  borderRadius:5,padding:"6px 16px",cursor:codeText.trim()?"pointer":"default",
                  fontSize:14,opacity:codeText.trim()?1:0.5}}>Send</button>
            </div>
          </div>
        </div>
      )}
      {replyTo&&(
        <div style={{display:"flex",alignItems:"center",gap:10,background:T.bgPanel,border:`1px solid ${T.accentDim}`,borderRadius:6,padding:"5px 10px",marginBottom:8,fontSize:13,color:T.textDim}}>
          <span style={{flexShrink:0}}>Replying to <b style={{color:T.text}}>{replyTo.nick}</b></span>
          <span style={{flex:1,minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",color:T.textFaint}}>{replyTo.text}</span>
          <button onClick={onCancelReply} aria-label="Cancel reply" style={{background:"none",border:"none",color:T.textDim,cursor:"pointer",fontSize:15}}>✕</button>
        </div>
      )}
      {dragging&&(
        <div style={{position:"fixed",inset:0,zIndex:350,background:"#00000099",display:"flex",alignItems:"center",justifyContent:"center",pointerEvents:"none"}}>
          <div style={{border:`3px dashed ${T.accent}`,borderRadius:16,padding:"36px 56px",color:T.textBright,fontSize:20,background:T.bgPanel}}>Drop a picture to send it</div>
        </div>
      )}
      {attachNote&&!attachment&&<div style={{fontSize:13,color:T.amber||T.accent,padding:"0 4px 8px"}}>{attachNote}</div>}
      {attachment&&(
        <div style={{display:"flex",alignItems:"center",gap:12,background:T.bgPanel,border:`1px solid ${T.accentDim}`,borderRadius:8,padding:8,marginBottom:8}}>
          <img src={attachment.url} alt="" style={{width:56,height:56,objectFit:"cover",borderRadius:6}}/>
          <div style={{flex:1,minWidth:0,fontSize:14,color:T.text}}>
            <div style={{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{attachment.file.name||"Pasted picture"}</div>
            <div style={{fontSize:12,color:T.textFaint}}>{sizeText(attachment.file.size)}{attachNote?` · ${attachNote}`:""}</div>
          </div>
          <button onClick={sendAttachment} disabled={uploading}
            style={{background:T.accent,border:"none",color:"#0a1628",fontWeight:700,borderRadius:5,padding:"6px 14px",cursor:"pointer",fontSize:14}}>Send</button>
          <button onClick={()=>{dropAttachment();setAttachNote("");}}
            style={{background:"none",border:`1px solid ${T.border}`,color:T.textDim,borderRadius:5,padding:"6px 12px",cursor:"pointer",fontSize:14}}>Cancel</button>
        </div>
      )}
      {emojiSug&&(
        <div role="listbox" aria-label="Emoji suggestions" style={{background:T.bgPanel,border:`1px solid ${T.accentDim}`,borderRadius:6,padding:"4px 0",marginBottom:8,maxHeight:260,overflowY:"auto"}}>
          {emojiSug.items.map((e,n)=>(
            <div key={e.char} role="option" aria-selected={n===emojiIdx} onMouseDown={ev=>{ev.preventDefault();chooseEmoji(e.char);}} onMouseEnter={()=>setEmojiIdx(n)}
              style={{padding:"4px 14px",fontSize:14,cursor:"pointer",display:"flex",gap:12,alignItems:"center",
                background:n===emojiIdx?T.accentBg:"transparent",color:n===emojiIdx?T.accent:T.textDim}}>
              <span style={{fontSize:20,width:26}}>{e.char}</span>
              <span>:{e.codes[0]||e.name}:</span>
              <span style={{fontSize:12,color:T.textFaint}}>{e.name}</span>
            </div>
          ))}
        </div>
      )}
      {emojiOpen&&<EmojiPicker index={emojiIndex} onClose={()=>setEmojiOpen(false)} onPick={char=>{chooseEmoji(char);}}/>}
      {suggest.length>0&&(
        <div style={{background:T.bgPanel,border:`1px solid ${T.accentDim}`,borderRadius:6,
          padding:"4px 0",marginBottom:8,maxHeight:200,overflowY:"auto"}}>
          {suggest.map((cmd,i)=>(
            <div key={cmd} onClick={()=>{setVal(cmd+" ");setSuggest([]);inputRef.current?.focus();}}
              style={{padding:"5px 14px",fontSize:14,cursor:"pointer",display:"flex",gap:12,
                background:i===sugIdx?T.accentBg:"transparent",
                color:i===sugIdx?T.accent:T.textDim}}
              onMouseEnter={()=>setSugIdx(i)}>
              <span style={{fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",minWidth:130,flexShrink:0}}>{cmd}</span>
              <span style={{fontSize:13,color:T.textFaint,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{CMDS[cmd]}</span>
            </div>
          ))}
        </div>
      )}
      {pending&&(
        <div style={{background:T.bgPanel,border:`1px solid ${T.accentDim}`,borderRadius:6,
          padding:"8px 12px",marginBottom:8,fontSize:14,color:T.text,display:"flex",
          alignItems:"center",gap:10,flexWrap:"wrap"}}>
          <span style={{flex:1,minWidth:200}}>
            {pending.length>MAX_DIRECT_LINES
              ? `That is ${pending.length} lines. IRC has no multi-line messages, so it would send ${pending.length} separate messages.`
              : `IRC has no multi-line messages. This will send ${pending.length} separate messages.`}
            {commandLines(pending).length>0&&(
              <span style={{color:T.amber||T.accent}}> {commandLines(pending).length===1?"One line starts":`${commandLines(pending).length} lines start`} with / and will run as a command.</span>
            )}
          </span>
          {pending.length<=MAX_DIRECT_LINES&&(
            <button onClick={confirmPending}
              style={{background:T.accent,border:"none",color:"#0a1628",fontWeight:700,borderRadius:5,
                padding:"5px 12px",cursor:"pointer",fontSize:14}}>Send {pending.length} messages</button>
          )}
          {onCodeUpload&&(
            <button onClick={sendPendingAsCode}
              style={{background:"none",border:`1px solid ${T.accentDim}`,color:T.accent,borderRadius:5,
                padding:"5px 12px",cursor:"pointer",fontSize:14}}>Send as code block</button>
          )}
          <button onClick={()=>{setPending(null);inputRef.current?.focus();}}
            style={{background:"none",border:`1px solid ${T.border}`,color:T.textDim,borderRadius:5,
              padding:"5px 12px",cursor:"pointer",fontSize:14}}>Keep editing</button>
        </div>
      )}
      <div role="toolbar" aria-label="Message tools" className="kc-tools" style={{display:"flex",alignItems:"center",gap:2,padding:"0 0 8px",color:T.textDim}}>
        {[["bold","B","Bold (Ctrl+B)",{fontWeight:700}],["italic","I","Italic (Ctrl+I)",{fontStyle:"italic"}],["strike","S","Strikethrough",{textDecoration:"line-through"}]].map(([name,face,title,st])=>(
          <button key={name} type="button" title={title} aria-label={title} aria-pressed={lit[name]} disabled={disabled}
            onMouseDown={e=>e.preventDefault()} onClick={()=>style(name)}
            style={{...toolBtn(disabled),fontSize:15,
              background:lit[name]?T.accentBg:"transparent",color:lit[name]?T.accent:T.textDim,
              outline:lit[name]?`1px solid ${T.accentDim}`:"none",...st}}>{face}</button>
        ))}
        <span aria-hidden="true" style={{width:1,height:20,background:T.borderMid,margin:"0 6px"}}/>
        <button type="button" title="Emoji" aria-label="Emoji" data-emoji-toggle disabled={disabled}
          onClick={()=>{ needEmoji(); setEmojiOpen(o=>!o); }}
          style={{...toolBtn(disabled),fontSize:18,lineHeight:1}}>😀</button>
        {onPhotoUpload&&(
          <>
            <input ref={photoRef} type="file" accept="image/*" style={{display:"none"}} onChange={handlePhoto}/>
            <button type="button" title="Upload photo" aria-label="Upload photo" disabled={disabled||uploading}
              onClick={()=>photoRef.current?.click()} style={toolBtn(disabled||uploading)}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
                <circle cx="8.5" cy="8.5" r="1.5"/>
                <polyline points="21 15 16 10 5 21"/>
              </svg>
            </button>
          </>
        )}
        {onCodeUpload&&(
          <button type="button" title="Paste code block" aria-label="Paste code block" disabled={disabled||uploading}
            onClick={()=>setCodeModal(true)} style={toolBtn(disabled||uploading)}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="16 18 22 12 16 6"/>
              <polyline points="8 6 2 12 8 18"/>
            </svg>
          </button>
        )}
        {netId&&target&&canSchedule&&(
          <ScheduleMenu netId={netId} target={target} compose={composeScheduled} done={clearBox} disabled={disabled}
            canSchedule={canSchedule} networkNames={networkNames}/>
        )}
      </div>
      <div style={{display:"flex",alignItems:"flex-end",gap:10,background:T.bgInput,
        borderRadius:9,border:`1px solid ${T.borderFaint}`,padding:"9px 14px",opacity:disabled?0.45:1}}>
        <span style={{fontSize:14,color:T.textMono,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",
          flexShrink:0,userSelect:"none",lineHeight:LINE_H+"px"}}>{label}</span>
        <span style={{color:T.textFaint,flexShrink:0,fontSize:16,lineHeight:LINE_H+"px"}}>›</span>
        <textarea ref={inputRef} value={val} disabled={disabled} rows={1} enterKeyHint="send"
          onSelect={e=>setCaret(e.currentTarget.selectionStart)}
          onChange={e=>{setVal(e.target.value);updateSuggest(e.target.value);updateEmojiSug(e.target.value,e.target.selectionStart);typingSender.input(e.target.value);if(pending)setPending(null);}}
          onPaste={e=>{
            const files=Array.from(e.clipboardData?.files||[]);
            if (files.length&&onPhotoUpload) { e.preventDefault(); takeFiles(files); }
          }}
          onKeyDown={e=>{
            if (e.nativeEvent.isComposing) return;
            const el=e.currentTarget;
            if (attachment&&e.key==="Enter"&&!e.shiftKey&&!stripMarks(val).trim()) { e.preventDefault(); sendAttachment(); return; }
            if (attachment&&e.key==="Escape") { dropAttachment(); setAttachNote(""); return; }
            if (replyTo&&e.key==="Escape"&&!emojiSug&&!suggest.length) { onCancelReply?.(); return; }
            if ((e.ctrlKey||e.metaKey)&&!e.shiftKey&&!e.altKey&&["b","i"].includes(e.key.toLowerCase())) {
              e.preventDefault(); style(e.key.toLowerCase()==="b"?"bold":"italic"); return;
            }
            if ((e.key==="Backspace"||e.key==="Delete")&&el.selectionStart===el.selectionEnd) {
              const r=deleteRange(val, el.selectionStart, e.key);
              if (r) { e.preventDefault(); setVal(val.slice(0,r.from)+val.slice(r.to)); setCaret(r.from); wantSel.current={start:r.from,end:r.from}; return; }
            }
            if (emojiSug) {
              if (e.key==="ArrowDown") { e.preventDefault(); setEmojiIdx(i=>Math.min(emojiSug.items.length-1,i+1)); return; }
              if (e.key==="ArrowUp")   { e.preventDefault(); setEmojiIdx(i=>Math.max(0,i-1)); return; }
              if (e.key==="Enter"||e.key==="Tab") { e.preventDefault(); chooseEmoji(emojiSug.items[emojiIdx].char); return; }
              if (e.key==="Escape") { e.preventDefault(); setEmojiSug(null); return; }
            }
            if (e.key==="Enter") {
              if (e.shiftKey) return; // new line
              e.preventDefault();
              if (suggest.length>0&&val.trim()!==suggest[sugIdx]) { setVal(suggest[sugIdx]+" "); setSuggest([]); return; }
              if (pending) { confirmPending(); return; }
              submit();
            } else if (e.key==="ArrowUp") {
              if (suggest.length>0) { e.preventDefault(); setSugIdx(i=>Math.max(0,i-1)); return; }
              if (!caretOnFirstLine(val, el.selectionStart)) return; // move within the text
              e.preventDefault();
              const r=navigate(histRef.current[winKey]||[], navRef.current, "up", val);
              navRef.current=r.state; if (r.value!==null) setVal(r.value);
            } else if (e.key==="ArrowDown") {
              if (suggest.length>0) { e.preventDefault(); setSugIdx(i=>Math.min(suggest.length-1,i+1)); return; }
              if (!caretOnLastLine(val, el.selectionEnd)) return; // move within the text
              e.preventDefault();
              const r=navigate(histRef.current[winKey]||[], navRef.current, "down", val);
              navRef.current=r.state; if (r.value!==null) setVal(r.value);
            } else if (e.key==="Tab") {
              e.preventDefault();
              if (suggest.length>0) { setVal(suggest[sugIdx]+" "); setSuggest([]); }
            } else if (e.key==="Escape") { setSuggest([]); setPending(null); }
          }}
          placeholder={disabled?"Not connected — type /connect to reconnect":`Message ${label} as ${nick}…`}
          style={{flex:1,background:"transparent",border:"none",outline:"none",
            color:T.text,fontSize:17,caretColor:T.accent,fontFamily:"inherit",
            lineHeight:LINE_H+"px",resize:"none",padding:0,margin:0,overflowY:"hidden"}}
        />
        {/* Touch screens: the Return key is not a reliable way to send (it can also be
            part of typing with predictive text), so there is a button. Shown only
            where the main pointer is a finger; a keyboard has Enter. */}
        <button className="kc-send" type="button" title="Send" aria-label="Send message" data-testid="send"
          disabled={disabled||uploading||(!stripMarks(val).trim()&&!attachment)}
          onMouseDown={e=>e.preventDefault()}
          onClick={()=>{
            if (suggest.length>0&&val.trim()!==suggest[sugIdx]) { setVal(suggest[sugIdx]+" "); setSuggest([]); return; }
            if (pending) { confirmPending(); return; }
            if (attachment&&!stripMarks(val).trim()) { sendAttachment(); return; }
            submit();
            inputRef.current?.focus();
          }}
          style={{background:T.accent,border:"none",color:"#0a1628",borderRadius:"50%",width:36,height:36,
            alignItems:"center",justifyContent:"center",flexShrink:0,cursor:"pointer",padding:0,
            opacity:(disabled||uploading||(!stripMarks(val).trim()&&!attachment))?0.4:1}}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/>
          </svg>
        </button>
      </div>
    </div>
  );
}
