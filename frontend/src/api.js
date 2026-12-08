import { API_BASE } from "./config.js";

// ─── Networks REST API ────────────────────────────────────────────────────────
export const API = {
  listNetworks:      ()     => fetch(`${API_BASE}/networks`,{credentials:"include"}).then(r => r.json()),
  createNetwork:     (b)    => fetch(`${API_BASE}/networks`, {
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(b), credentials:"include"
  }).then(r => r.json()),
  scheduledList:     () => fetch(`${API_BASE.replace("/networks","")}/scheduled`, { credentials:"include" }).then(r => r.ok ? r.json() : null).catch(() => null),
  scheduledSave:     (id, body) => fetch(`${API_BASE.replace("/networks","")}/scheduled${id?"/"+id:""}`, {
    method:id?"PUT":"POST", headers:{"Content-Type":"application/json"}, credentials:"include", body:JSON.stringify(body)
  }).then(async r => ({ ok:r.ok, ...(await r.json().catch(() => ({}))) })),
  scheduledSendNow:  (id) => fetch(`${API_BASE.replace("/networks","")}/scheduled/${id}/send`, { method:"POST", credentials:"include" }).then(r => r.ok),
  scheduledDelete:   (id) => fetch(`${API_BASE.replace("/networks","")}/scheduled/${id}`, { method:"DELETE", credentials:"include" }).then(r => r.ok),
  scheduledPolicy:   (late_policy) => fetch(`${API_BASE.replace("/networks","")}/scheduled/settings`, {
    method:"PUT", headers:{"Content-Type":"application/json"}, credentials:"include", body:JSON.stringify({ late_policy })
  }).then(r => r.ok),
  getDigest:         (all) => fetch(`${API_BASE.replace("/networks","")}/digest${all?"?all=1":""}`, { credentials:"include" }).then(r => r.ok ? r.json() : null).catch(() => null),
  getUnread:         () => fetch(`${API_BASE.replace("/networks","")}/unread`, { credentials:"include" }).then(r => r.ok ? r.json() : null).catch(() => null),
  setReadMarker:     (networkId, target, time) => fetch(`${API_BASE.replace("/networks","")}/read-markers`, {
    method:"PUT", credentials:"include", headers:{"Content-Type":"application/json"},
    body: JSON.stringify({ network_id: networkId, target, time }) }).catch(() => null),
  markAllRead:       () => fetch(`${API_BASE.replace("/networks","")}/read-markers/all`, { method:"POST", credentials:"include" }).catch(() => null),
  getNetworkAvatars: (id) => fetch(`${API_BASE}/networks/${id}/avatars`, { credentials:"include" }).then(r => r.ok ? r.json() : {}).catch(() => ({})),
  getInputHistory:   (id,target) => fetch(`${API_BASE}/networks/${id}/input-history?target=${encodeURIComponent(target||"")}`,
    {credentials:"include"}).then(r => r.ok ? r.json() : []),
  addInputHistory:   (id,target,text,keepServices) => fetch(`${API_BASE}/networks/${id}/input-history`, {
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({target,text,keep_services:!!keepServices}), credentials:"include"
  }),
  deleteNetwork:     (id)   => fetch(`${API_BASE}/networks/${id}`, { method:"DELETE", credentials:"include" }),
  updateNetwork:     (id,b) => fetch(`${API_BASE}/networks/${id}`, {
    method:"PATCH", headers:{"Content-Type":"application/json"}, body:JSON.stringify(b), credentials:"include"
  }).then(r => r.json()),
  disconnectNetwork: (id)   => fetch(`${API_BASE}/networks/${id}/disconnect`, { method:"POST", credentials:"include" }),
  connectNetwork:    (id)   => fetch(`${API_BASE}/networks/${id}/connect`,    { method:"POST", credentials:"include" }),
  updateProfile:     (b)    => fetch(`${API_BASE.replace("/networks","")}/profile`, {
    method:"PATCH", headers:{"Content-Type":"application/json"}, body:JSON.stringify(b), credentials:"include"
  }).then(r => r.json()),
  uploadAvatar:      (file) => {
    const fd = new FormData(); fd.append("avatar", file);
    return fetch(`${API_BASE.replace("/networks","")}/profile/avatar`, {
      method:"POST", body:fd, credentials:"include"
    }).then(r => r.json());
  },
  getAvatarByUsername: (username) => fetch(`${API_BASE.replace("/networks","")}/users/avatar/${encodeURIComponent(username)}`, {
    credentials:"include"
  }).then(r => r.ok ? r.json() : null),
  uploadPhoto: (file) => {
    const fd = new FormData(); fd.append("photo", file);
    return fetch(`${API_BASE.replace("/networks","")}/upload/photo`, {
      method:"POST", body:fd, credentials:"include"
    }).then(r => r.json());
  },
  uploadSnippet: (code, lang) => {
    const fd = new FormData(); fd.append("code", code); if (lang) fd.append("lang", lang);
    return fetch(`${API_BASE.replace("/networks","")}/upload/snippet`, {
      method:"POST", body:fd, credentials:"include"
    }).then(r => r.json());
  },
};

// ─── Auth API helpers ─────────────────────────────────────────────────────────
export const AuthAPI = {
  setup:        ()    => fetch(`${API_BASE}/setup`).then(r=>r.json()),
  setupCreate:  (b)   => fetch(`${API_BASE}/setup`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b),credentials:"include"}).then(r=>r.json()),
  login:        (b)   => fetch(`${API_BASE}/auth/login`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b),credentials:"include"}).then(r=>r.json()),
  logout:       ()    => fetch(`${API_BASE}/auth/logout`,{method:"POST",credentials:"include"}).then(r=>r.json()),
  me:           ()    => fetch(`${API_BASE}/auth/me`,{credentials:"include"}).then(r=>{if(!r.ok)throw new Error("unauth");return r.json();}),
  listUsers:    ()    => fetch(`${API_BASE}/admin/users`,{credentials:"include"}).then(r=>r.json()),
  createUser:   (b)   => fetch(`${API_BASE}/admin/users`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b),credentials:"include"}).then(r=>r.json()),
  updateUser:   (id,b)=> fetch(`${API_BASE}/admin/users/${id}`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(b),credentials:"include"}).then(r=>r.json()),
  deleteUser:   (id)  => fetch(`${API_BASE}/admin/users/${id}`,{method:"DELETE",credentials:"include"}),
  ldapStatus:   ()    => fetch(`${API_BASE}/admin/ldap`,{credentials:"include"}).then(r=>r.json()),
  ldapRecheck:  (force) => fetch(`${API_BASE}/admin/ldap/recheck${force?"?force=1":""}`,{method:"POST",credentials:"include"}).then(r=>r.json()),
  ldapSettings: ()    => fetch(`${API_BASE}/admin/ldap/settings`,{credentials:"include"}).then(r=>r.json()),
  ldapSave:     (b)   => fetch(`${API_BASE}/admin/ldap/settings`,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify(b),credentials:"include"}).then(async r=>{const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||"could not save");return j;}),
  ldapTrySettings: (b) => fetch(`${API_BASE}/admin/ldap/settings/test`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b),credentials:"include"}).then(async r=>{const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||"could not test");return j;}),
  ldapBrowse:   (b)   => fetch(`${API_BASE}/admin/ldap/settings/browse`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b),credentials:"include"}).then(async r=>{const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||"could not read the directory");return j;}),
  ldapReset:    ()    => fetch(`${API_BASE}/admin/ldap/settings`,{method:"DELETE",credentials:"include"}).then(async r=>{const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||"could not remove");return j;}),
  ldapTest:     (username) => fetch(`${API_BASE}/admin/ldap/test`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username}),credentials:"include"}).then(r=>r.json()),
};

// ─── Backup and restore ──────────────────────────────────────────────────────
// Downloads come back as a file, so they are not JSON. The passphrase travels
// in the request body, never in a URL.
export const BackupAPI = {
  download: async (admin, body) => {
    const r = await fetch(`${API_BASE}/${admin ? "admin/" : ""}backup/export`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), credentials: "include" });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || "could not make the backup"); }
    return { blob: await r.blob(), disposition: r.headers.get("Content-Disposition"), note: r.headers.get("X-Backup-Note") };
  },
  // The file goes last: the server reads the other fields before it starts on the file.
  restore: async (admin, fields, file) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, String(v));
    fd.append("file", file);
    const r = await fetch(`${API_BASE}/${admin ? "admin/" : ""}backup/restore`, { method: "POST", body: fd, credentials: "include" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "the restore failed");
    return j;
  },
};

// Whether KoreChat publishes this person's picture to IRC networks that can
// show it. `available` is false until the administrator sets PUBLIC_URL.
export const AvatarShareAPI = {
  get: async () => {
    const r = await fetch(`${API_BASE}/profile/avatar-sharing`, { credentials: "include" });
    if (!r.ok) throw new Error("could not read the setting");
    return r.json();
  },
  set: async share => {
    const r = await fetch(`${API_BASE}/profile/avatar-sharing`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, credentials: "include", body: JSON.stringify({ share }) });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || "could not save the setting"); }
    return r.json();
  },
};

// ─── Passkeys ─────────────────────────────────────────────────────────────────
const pkJSON = async (method, path, body) => {
  const r = await fetch(`${API_BASE}${path}`, {
    method, credentials: "include",
    ...(body !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  let data = null;
  try { data = await r.json(); } catch { /* no body */ }
  if (!r.ok) { const e = new Error((data && data.error) || `request failed (${r.status})`); e.status = r.status; throw e; }
  return data;
};

export const PasskeyAPI = {
  available:     () => fetch(`${API_BASE}/auth/passkeys/config`).then(r => r.ok ? r.json() : { available: false }).then(d => !!d.available).catch(() => false),
  loginBegin:    () => pkJSON("POST", "/auth/passkeys/login/begin"),
  loginFinish:   (session, answer) => pkJSON("POST", `/auth/passkeys/login/finish?session=${encodeURIComponent(session)}`, answer),
  list:          () => pkJSON("GET", "/profile/passkeys"),
  registerBegin: password => pkJSON("POST", "/profile/passkeys/begin", { password }),
  registerFinish:(name, answer) => pkJSON("POST", `/profile/passkeys/finish?name=${encodeURIComponent(name)}`, answer),
  rename:        (id, name) => pkJSON("PATCH", `/profile/passkeys/${encodeURIComponent(id)}`, { name }),
  remove:        id => pkJSON("DELETE", `/profile/passkeys/${encodeURIComponent(id)}`),
};

// ─── Moving a local account to the directory ──────────────────────────────────
export const MoveAPI = {
  offer:    () => pkJSON("GET", "/profile/directory-move"),
  moveMine: (localPassword, directoryPassword) => pkJSON("POST", "/profile/directory-move", { local_password: localPassword, directory_password: directoryPassword }),
  preview:  () => pkJSON("GET", "/admin/ldap/move"),
  move:     userIds => pkJSON("POST", "/admin/ldap/move", { user_ids: userIds, confirm: true }),
};
