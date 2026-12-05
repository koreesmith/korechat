import { useEffect, useState } from "react";
import { useTheme } from "../theme.jsx";
import { loadPreview, previewUrl, previewsEnabled, proxiedImage } from "../linkPreview.js";

// A small card under a message with the title, description and picture of the
// first link in it. Fetched by the server, shown only when the page has
// something to say.
export function LinkPreview({ text, onImgLoad }) {
  const T = useTheme();
  const [p, setP] = useState(null);
  const url = previewsEnabled() ? previewUrl(text, window.location.origin) : null;
  useEffect(() => {
    let live = true;
    setP(null);
    if (url) loadPreview(url).then(r => { if (live) setP(r); });
    return () => { live = false; };
  }, [url]);
  const shown = !!(url && p && (p.title || p.description));
  // A card changes the height of the list, so let it keep its place.
  useEffect(() => { if (shown) onImgLoad?.(); }, [shown]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!url || !p || (!p.title && !p.description)) return null;
  return (
    <a href={p.url} target="_blank" rel="noopener noreferrer" data-testid="link-preview"
      style={{display:"flex",gap:12,marginTop:6,maxWidth:480,textDecoration:"none",color:"inherit",
        background:T.bgPanel,border:`1px solid ${T.border}`,borderLeft:`3px solid ${T.accent}`,borderRadius:6,padding:"8px 10px"}}>
      <div style={{minWidth:0,flex:1}}>
        {p.site&&<div style={{fontSize:12,color:T.textFaint,marginBottom:2}}>{p.site}</div>}
        {p.title&&<div style={{fontSize:14,fontWeight:600,color:T.accent,overflow:"hidden",textOverflow:"ellipsis",display:"-webkit-box",WebkitLineClamp:2,WebkitBoxOrient:"vertical"}}>{p.title}</div>}
        {p.description&&<div style={{fontSize:13,color:T.textDim,marginTop:2,overflow:"hidden",display:"-webkit-box",WebkitLineClamp:3,WebkitBoxOrient:"vertical"}}>{p.description}</div>}
      </div>
      {p.image&&<img src={proxiedImage(p.image)} alt="" loading="lazy" onLoad={onImgLoad}
        onError={e=>{e.currentTarget.style.display="none";}}
        style={{width:72,height:72,objectFit:"cover",borderRadius:4,flexShrink:0}}/>}
    </a>
  );
}
