import React from "react";
import { API } from "../api.js";
import { nickColor } from "../helpers.jsx";
import { useTheme } from "../theme.jsx";

// ─── Avatar ───────────────────────────────────────────────────────────────────
// Avatar cache: nick → {url, ts}
// url=null means "no avatar found" but will retry after TTL
export const _avatarCache = {};
export const AVATAR_HIT_TTL  = 300_000; // 5 min for successful hits
export const AVATAR_MISS_TTL =  30_000; // 30 sec retry for misses

export function useAvatar(nick) {
  const [url, setUrl] = React.useState(() => _avatarCache[nick]?.url ?? undefined);
  React.useEffect(() => {
    if (!nick) return;
    const cached = _avatarCache[nick];
    const ttl = cached?.url ? AVATAR_HIT_TTL : AVATAR_MISS_TTL;
    // Fetch if: never fetched, or cache was deleted (undefined), or TTL expired
    if (cached === undefined || (Date.now() - (cached.ts || 0) > ttl)) {
      API.getAvatarByUsername(nick).then(data => {
        const avatarUrl = data?.avatar_url || null;
        _avatarCache[nick] = { url: avatarUrl, ts: Date.now() };
        setUrl(avatarUrl);
      }).catch(() => {
        _avatarCache[nick] = { url: null, ts: Date.now() };
        setUrl(null);
      });
    } else if (cached.url !== url) {
      // Cache has a value but state is stale (e.g. after bust+re-fetch in another component)
      setUrl(cached.url);
    }
  }, [nick]);
  return url;
}

export function Avatar({ nick, size=28 }) {
  const c = nickColor(nick);
  const avatarUrl = useAvatar(nick);
  if (avatarUrl) {
    return (
      <img src={avatarUrl} alt={nick}
        style={{width:size,height:size,borderRadius:"50%",objectFit:"cover",flexShrink:0,
          border:`1.5px solid ${c}44`}}
        onError={e => { _avatarCache[nick] = { url: null, ts: Date.now() }; e.target.style.display="none"; }}
      />
    );
  }
  return (
    <div style={{width:size,height:size,borderRadius:"50%",background:c+"18",border:`1.5px solid ${c}33`,
      display:"flex",alignItems:"center",justifyContent:"center",fontSize:size*0.44,
      fontWeight:700,color:c,flexShrink:0,fontFamily:"'Inter var','Inter',sans-serif"}}>
      {(nick[0]||"?").toUpperCase()}
    </div>
  );
}

// ─── StatusDot ────────────────────────────────────────────────────────────────
export function StatusDot({ status }) {
  const T=useTheme();
  const C={connected:T.green,connecting:T.amber,disconnected:T.textGhost,error:T.red};
  const G={connected:`0 0 6px ${T.green}88`,connecting:`0 0 6px ${T.amber}66`};
  const c=C[status]||C.disconnected;
  return <div style={{width:7,height:7,borderRadius:"50%",background:c,boxShadow:G[status]||"none",flexShrink:0}} />;
}
