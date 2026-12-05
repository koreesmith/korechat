import React from "react";
import { API } from "../api.js";
import { nickColor } from "../helpers.jsx";
import { useTheme } from "../theme.jsx";
import { proxiedImage } from "../linkPreview.js";
import { externalAvatar, useAvatarVersion } from "../avatars.js";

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

// Picture order: a KoreChat user on this instance, then one the person published
// with IRCv3 metadata on netId (if the reader allows that), then a generated
// letter badge.
export function Avatar({ nick, size=28, netId }) {
  const c = nickColor(nick);
  useAvatarVersion();
  const [bad, setBad] = React.useState("");
  const own = useAvatar(nick);
  const ext = externalAvatar(netId, nick);
  const avatarUrl = own || (ext && ext !== bad ? ext : null);
  if (avatarUrl) {
    return (
      <img src={own ? avatarUrl : proxiedImage(avatarUrl)} alt={nick}
        style={{width:size,height:size,borderRadius:"50%",objectFit:"cover",flexShrink:0,
          border:`1.5px solid ${c}44`}}
        referrerPolicy="no-referrer" loading="lazy"
        onError={() => { if (own) _avatarCache[nick] = { url: null, ts: Date.now() }; else setBad(ext); }}
      />
    );
  }
  return (
    <div style={{width:size,height:size,borderRadius:"50%",background:c+"18",border:`1.5px solid ${c}33`,
      display:"flex",alignItems:"center",justifyContent:"center",fontSize:size*0.44,
      fontWeight:700,color:c,flexShrink:0,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>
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
