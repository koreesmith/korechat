import { Fragment } from "react";
import { SnippetBlock } from "./components/Messages.jsx";
import { proxiedImage } from "./linkPreview.js";
import { cssFor, hasFormat, parseFormat } from "./ircFormat.js";

// ─── Helpers ──────────────────────────────────────────────────────────────────
export function fmtTime(iso) {
  try { return new Date(iso).toLocaleTimeString([], { hour:"2-digit", minute:"2-digit" }); }
  catch { return ""; }
}
export function nickColor(nick) {
  const p = ["#7eb8f7","#f7a07e","#a0f77e","#f7d07e","#d07ef7","#7ef7d0","#f77ea0","#7ea0f7","#f7f77e","#f77ef7"];
  let h = 0;
  for (let i = 0; i < nick.length; i++) h = (h * 31 + nick.charCodeAt(i)) & 0x7fffffff;
  return p[h % p.length];
}
// Messages with IRC formatting codes (bold, italic, underline, strike, monospace,
// colour) are split into styled runs; links and mentions work inside each run.
export function renderText(text, myNick, T, onLinkClick, onImgLoad, onImgClick) {
  if (!text) return "";
  if (!hasFormat(text)) return renderPlain(text, myNick, T, onLinkClick, onImgLoad, onImgClick);
  return parseFormat(text).map((run, i) => {
    const inner = renderPlain(run.text, myNick, T, onLinkClick, onImgLoad, onImgClick);
    const css = cssFor(run.style);
    return Object.keys(css).length ? <span key={i} style={css}>{inner}</span> : <Fragment key={i}>{inner}</Fragment>;
  });
}

// Server notices and help text: bold, colour and the rest are shown, stray
// control characters are dropped, and nothing is turned into a link or picture.
export function renderSystemText(text) {
  if (!text) return "";
  return parseFormat(text).map((run, i) => {
    const css = cssFor(run.style);
    return Object.keys(css).length ? <span key={i} style={css}>{run.text}</span> : <Fragment key={i}>{run.text}</Fragment>;
  });
}

function renderPlain(text, myNick, T, onLinkClick, onImgLoad, onImgClick) {
  if (!text) return "";
  const accent  = T?.accent || "#7eb8f7";
  const red     = T?.red    || "#f7a07e";
  const URL_RE     = /(https?:\/\/[^\s<>"]+)/g;
  const IMAGE_RE   = /\.(jpe?g|png|gif|webp)(\?[^\s]*)?$/i;
  const SNIPPET_RE = /\/snippets\/[a-zA-Z0-9_-]+/;
  const parts = []; let key = 0, last = 0, m;
  URL_RE.lastIndex = 0;
  while ((m = URL_RE.exec(text)) !== null) {
    if (m.index > last) parts.push(<span key={key++}>{text.slice(last, m.index)}</span>);
    const url = m[1];
    if (SNIPPET_RE.test(url)) {
      // Snippet URL: render inline code block, suppress raw URL text
      let snippetBase = url, snippetLang = "";
      try { const u = new URL(url); snippetLang = u.searchParams.get("lang")||""; snippetBase = u.origin + u.pathname; } catch {}
      parts.push(<SnippetBlock key={key++} url={snippetBase} lang={snippetLang} />);
    } else if (IMAGE_RE.test(url)) {
      // Image URL: show only the inline photo (clickable), suppress the raw URL text
      parts.push(
        <div key={key++} style={{marginTop:6}}>
          <img src={proxiedImage(url, window.location.origin)} alt="" loading="lazy" referrerPolicy="no-referrer" onLoad={onImgLoad}
            onClick={()=>onImgClick?.(url)}
            style={{maxWidth:"min(400px,100%)",maxHeight:300,borderRadius:6,display:"block",cursor:"pointer",
              border:`1px solid ${T?.border||"#ffffff18"}`}}/>
        </div>
      );
    } else {
      parts.push(<a key={key++} href={url} target="_blank" rel="noopener noreferrer"
        onClick={onLinkClick ? e => { e.preventDefault(); onLinkClick(url); } : undefined}
        style={{color:accent,textDecoration:"underline dotted",cursor:"pointer"}}>{url}</a>);
    }
    last = m.index + url.length;
  }
  const rest = text.slice(last);
  if (rest) {
    const mp = []; let ml = 0, mm; const MR = /@(\w+)/g;
    while ((mm = MR.exec(rest)) !== null) {
      if (mm.index > ml) mp.push(<span key={key++}>{rest.slice(ml, mm.index)}</span>);
      const isMe = mm[1] === myNick;
      mp.push(<mark key={key++} style={{background:isMe?red+"22":accent+"22",
        color:isMe?red:accent,borderRadius:3,padding:"0 3px"}}>{mm[0]}</mark>);
      ml = mm.index + mm[0].length;
    }
    if (ml < rest.length) mp.push(<span key={key++}>{rest.slice(ml)}</span>);
    parts.push(...mp);
  }
  return parts.length ? parts : text;
}

export const MONO = { fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif" };
