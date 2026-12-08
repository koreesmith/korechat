// A fake backend for browser tests: REST API plus a bouncer websocket.
// Three networks with a mix of channels and direct messages, some starred,
// some unread, one mention. Used by the smoke test and by scripts/shots.mjs.

export const user = {
  id: "u1", username: "koree", display_name: "Koree A. Smith", role: "admin", theme: "dark",
  sidebar_starred: JSON.stringify({
    n1: ["#ameth", "#korechat", "AmethBot"],
    n2: ["#agora"],
  }),
};

const networks = [
  { id: "n1", name: "Ameth", host: "irc.ameth.org", port: 6697, tls: true, nick: "koree", status: "connected" },
  { id: "n2", name: "Libera.Chat", host: "irc.libera.chat", port: 6697, tls: true, nick: "koree", status: "connected" },
  { id: "n3", name: "Undernet", host: "irc.undernet.org", port: 6667, tls: false, nick: "koree", status: "disconnected" },
];

const plan = {
  n1: {
    channels: ["#achewood", "#ameth", "#botworks", "#houston", "#korechat", "#pemt", "#chat", "#lobby", "#opers", "#seattle"],
    dms: ["AmethBot", "BetaMax", "ChanServ", "NickServ"],
    live: [
      ["#houston", "sig11", "anyone seen the forecast for friday?"],
      ["#houston", "Kavey", "rain, mostly"],
      ["#houston", "sig11", "ugh"],
      ["#korechat", "baka", "koree: the replay looks right now"],
      ["#opers", "ChanServ", "AKILL list updated"],
      ["AmethBot", "AmethBot", "backup finished"],
    ],
  },
  n2: {
    channels: ["#agora", "#almalinux", "#korechat", "#go-nuts", "#postgresql", "#irc"],
    dms: [],
    live: [["#go-nuts", "gopher", "generics question again"], ["#postgresql", "dba", "vacuum is not a backup"]],
  },
  n3: { channels: [], dms: [], live: [] },
};

// Older history the server holds for #ameth on the first network. It is
// served in pages by cursor, like the real endpoint.
const ARCHIVE = Array.from({ length: 350 }, (_, i) => ({
  id: i + 1, type: "PRIVMSG", nick: "carol", text: `archive line ${i}`,
  timestamp: new Date(Date.now() - (3 * 86400000) + i * 60000).toISOString(),
  msgid: `arch${i}`, cursor: String(i),
}));
export const historyRequests = [];
export const logRequests = [];
const OTHER_LOGS = [
  { id: 900, type: "PRIVMSG", nick: "Kavey", channel: "#ameth", target: "", text: "koree: did the mastodon update finish cleanly?", timestamp: new Date(Date.now() - 86400000).toISOString(), msgid: "men1", cursor: "900" },
  { id: 901, type: "PRIVMSG", nick: "bob", channel: "", target: "bob", text: "see you at the mastodon meetup", timestamp: new Date(Date.now() - 2 * 86400000).toISOString(), msgid: "dm1", cursor: "901" },
  { id: 902, type: "JOIN", nick: "alice", channel: "#ameth", target: "", text: "alice joined #ameth", timestamp: new Date(Date.now() - 3600000).toISOString(), msgid: "", cursor: "902" },
];
const ALL_LOGS = [...ARCHIVE.map(e => ({ ...e, channel: "#ameth", target: "" })), ...OTHER_LOGS]
  .map(e => ({ network_id: "n1", network_name: "Ameth", ...e }))
  .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

// Input history as the server keeps it, seeded with an earlier session.
const history = { "n1|#ameth": ["last thing I typed", "an older line"] };
export const historyPosts = [];
export const photoUploads = [];
export const previewRequests = [];
export const tagLines = [];
export const savedPosts = [];
const savedList = [];
export const markerPuts = [];
export const markAllCalls = [];
export const recheckCalls = [];
export const ldapSettingsCalls = [];
export const backupCalls = [];
export const pushCalls = [];
export const scheduledCalls = [];
export const notifyPrefsPuts = [];
export const sentLines = []; // the text of each chat message the page sent
export const sentCommands = []; // CLONES and PLAINUSERS lines the page sent
export const avatarShareCalls = [];
export const passkeyCalls = []; // what the page sent about passkeys
export const moveCalls = []; // what the page sent about moving accounts to the directory
export const archiveCursor = i => `${Date.parse(ARCHIVE[i].timestamp) * 1000}.${ARCHIVE[i].id}`;

// A plain picture of any size, for checking how wide pictures fit.
import zlib from "node:zlib";
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = buf => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function solidPng(w, h) {
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 0x80)]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(Buffer.concat(Array(h).fill(row)))), chunk("IEND", Buffer.alloc(0))]);
}
const WIDE_PNG = solidPng(900, 240);
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

export async function installFixture(page, { scheduled = [], digest = null, shareAvailable = true, pushOff = false, pushTestGone = false, authed = true, theme = "dark", unread = null, passkeys = null, move = null, caps = "echo-message message-tags draft/message-redaction", offered = "draft/chathistory echo-message message-tags sasl=PLAIN,EXTERNAL draft/message-redaction some-vendor-cap" } = {}) {
  let shareState = true; // the person's choice about publishing their picture
  // Pictures other users publish live on their own hosts.
  await page.route(/^https:\/\/avatars\.test\//, route => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
  await page.route("**/api/v1/**", route => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace("/api/v1", "");
    if (path === "/saved" || path.startsWith("/saved/")) {
      const method = route.request().method();
      if (method === "GET") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(savedList) });
      if (method === "DELETE") {
        const id = Number(path.split("/").pop());
        const i = savedList.findIndex(x => x.id === id);
        if (i >= 0) savedList.splice(i, 1);
        return route.fulfill({ status: 204 });
      }
      const b = route.request().postDataJSON();
      savedPosts.push(b);
      let it = savedList.find(x => x.network_id === b.network_id && x.msgid === b.msgid);
      if (!it) { it = { id: savedList.length + 1, created_at: new Date().toISOString() }; savedList.unshift(it); }
      Object.assign(it, { network_id: b.network_id, target: b.target.toLowerCase(), msgid: b.msgid, nick: b.nick, text: b.text, msg_time: b.msg_time });
      if (b.remind_at) { it.remind_at = b.remind_at; delete it.reminded_at; }
      if (b.clear_reminder) delete it.remind_at;
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(it) });
    }
    if (path === "/thread") {
      const at = d => new Date(Date.now() - d * 86400000).toISOString();
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([
        { id: 1, nick: "kavey", text: "worth a read https://news.test/story/42", timestamp: at(1), msgid: "story1", reply_to: "" },
        { id: 2, nick: "bob", text: "agreed, good read", timestamp: at(1), msgid: "story2", reply_to: "story1" },
      ]) });
    }
    if (path === "/reactions") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([{ msgid: "story1", nick: "bob", emoji: "🎉" }]) });
    }
    if (path === "/preview/image") {
      previewRequests.push({ kind: "image", url: url.searchParams.get("url") });
      if (/wide\.png/.test(url.searchParams.get("url") || "")) return route.fulfill({ status: 200, contentType: "image/png", body: WIDE_PNG });
      return route.fulfill({ status: 200, contentType: "image/png", body: PNG });
    }
    if (path === "/preview") {
      const target = url.searchParams.get("url") || "";
      previewRequests.push({ kind: "page", url: target });
      if (!target.startsWith("https://news.test/")) return route.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({ error: "nothing to preview" }) });
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ url: target, title: "Big news today", description: "A short description of the story.", site: "News Test", image: "https://news.test/lead.png" }) });
    }
    if (/^\/networks\/[^/]+\/avatars$/.test(path)) {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ bob: "https://avatars.test/bob.png" }) });
    }
    if (path === "/upload/photo" && route.request().method() === "POST") {
      photoUploads.push(route.request().headers()["content-type"] || "");
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ url: "/uploads/test.png" }) });
    }
    const hm = path.match(/^\/networks\/([^/]+)\/input-history$/);
    if (hm) {
      if (route.request().method() === "POST") {
        const { target, text } = route.request().postDataJSON();
        historyPosts.push({ net: hm[1], target, text });
        const k = `${hm[1]}|${target.toLowerCase()}`;
        const list = history[k] || (history[k] = []);
        if (list[0] !== text) list.unshift(text);
        return route.fulfill({ status: 204 });
      }
      const k = `${hm[1]}|${(url.searchParams.get("target") || "").toLowerCase()}`;
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(history[k] || []) });
    }
    if (path === "/history") {
      const q = url.searchParams;
      historyRequests.push(Object.fromEntries(q));
      const wanted = q.get("network_id") === "n1" && (q.get("channel") || "").toLowerCase() === "#ameth" && q.get("kind") !== "membership";
      const limit = Number(q.get("limit") || 100);
      let start, end;
      if (q.get("around")) { const c = Number(q.get("around")); start = Math.max(0, c - limit / 2 + 1); end = Math.min(ARCHIVE.length, start + limit); }
      else if (q.get("after")) { start = Number(q.get("after")) + 1; end = Math.min(ARCHIVE.length, start + limit); }
      else { end = q.get("before") ? Number(q.get("before")) : ARCHIVE.length; start = Math.max(0, end - limit); }
      const entries = wanted ? ARCHIVE.slice(start, end) : [];
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        entries, has_older: wanted && start > 0, has_newer: wanted && end < ARCHIVE.length,
        older_cursor: entries.length ? entries[0].cursor : "", newer_cursor: entries.length ? entries[entries.length - 1].cursor : "",
      }) });
    }
    if (path === "/logs") {
      const q = url.searchParams;
      logRequests.push(Object.fromEntries(q));
      let rows = ALL_LOGS;
      if (q.get("search")) rows = rows.filter(e => e.text.toLowerCase().includes(q.get("search").toLowerCase()));
      if (q.get("nick")) rows = rows.filter(e => e.nick.toLowerCase().startsWith(q.get("nick").toLowerCase()));
      if (q.get("channel")) rows = rows.filter(e => e.channel.toLowerCase() === q.get("channel").toLowerCase());
      if (q.get("conversation")) rows = rows.filter(e => e.target === q.get("conversation").toLowerCase());
      if (q.get("chat_only") === "true") rows = rows.filter(e => e.type === "PRIVMSG" || e.type === "NOTICE");
      if (q.get("type")) rows = rows.filter(e => e.type === q.get("type"));
      if (q.get("mentions") === "true") rows = rows.filter(e => /koree/i.test(e.text) && e.nick !== "koree");
      const offset = Number(q.get("offset") || 0), limit = Number(q.get("limit") || 50);
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        entries: rows.slice(offset, offset + limit), total: rows.length, limit, offset }) });
    }
    const json = (body, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path.startsWith("/scheduled")) {
      const m = route.request().method();
      const idm = /^\/scheduled\/(\d+)(\/send)?$/.exec(path);
      if (path === "/scheduled" && m === "GET") return json({ messages: scheduled, late_policy: "flag", max: 50, max_days: 90, max_bytes: 400 });
      if (path === "/scheduled" && m === "POST") {
        const b = route.request().postDataJSON();
        scheduledCalls.push({ method: m, body: b });
        if (b.text.length > 300) return json({ error: "that message is too long to schedule" }, 400);
        const item = { id: scheduled.length + 1, status: "waiting", attempts: 0, on_latest: "send", created_at: new Date().toISOString(), ...b };
        scheduled.push(item);
        return json(item, 201);
      }
      if (path === "/scheduled/settings") { scheduledCalls.push({ method: m, path, body: route.request().postDataJSON() }); return json({ ok: true }); }
      if (idm) {
        const id = Number(idm[1]), i = scheduled.findIndex(x => x.id === id);
        scheduledCalls.push({ method: idm[2] ? "SEND" : m, id, body: m === "PUT" ? route.request().postDataJSON() : null });
        if (i < 0) return json({ error: "gone" }, 404);
        if (idm[2]) { scheduled[i] = { ...scheduled[i], due_at: new Date().toISOString(), status: "waiting", note: "" }; return json({ ok: true }); }
        if (m === "DELETE") { scheduled.splice(i, 1); return json({ ok: true }); }
        if (m === "PUT") { scheduled[i] = { ...scheduled[i], ...route.request().postDataJSON(), status: "waiting", note: "" }; return json(scheduled[i]); }
      }
    }
    if (path === "/digest") return json(digest ? { enabled: true, places: route.request().url().includes("all=1") ? digest.all || digest.places : digest.places, total: digest.total ?? digest.places.length } : { enabled: true, places: [], total: 0 });
    if (path === "/unread") return json({ enabled: !!unread, windows: unread || [] });
    if (path === "/read-markers" && route.request().method() === "PUT") { markerPuts.push(route.request().postDataJSON()); return route.fulfill({ status: 204 }); }
    if (path === "/read-markers/all") { markAllCalls.push(Date.now()); return route.fulfill({ status: 204 }); }
    if (path === "/admin/users") return json([
      { id: "u1", username: "koree", display_name: "Koree A. Smith", role: "admin", auth_source: "local" },
      { id: "u2", username: "carol", display_name: "Carol Jones", role: "user", auth_source: "ldap", directory_checked_at: new Date(Date.now() - 20 * 60e3).toISOString() },
      { id: "u3", username: "dan", display_name: "Dan Gone", role: "user", auth_source: "ldap", disabled_at: new Date().toISOString() },
    ]);
    if (path === "/admin/ldap") return json({ enabled: true, url: "ldaps://ldap.example.org:636", tls: "ldaps", bind_dn: "cn=reader,dc=example,dc=org",
      user_base: "ou=people,dc=example,dc=org", user_filter: "(uid={username})", username_attr: "uid", allow_filter: "", admin_filter: "(memberOf=cn=admins,dc=example,dc=org)", recheck_seconds: 3600, last_recheck: null });
    if (path === "/admin/ldap/settings") {
      const m = route.request().method();
      if (m !== "GET") ldapSettingsCalls.push({ method: m, body: route.request().postDataJSON?.() ?? null });
      return json({ enabled: true, url: "ldaps://ldap.example.org:636", bind_dn: "cn=reader,dc=example,dc=org", user_base: "ou=people,dc=example,dc=org",
        user_filter: "(uid={username})", username_attr: "uid", display_attr: "cn", allow_filter: "", admin_filter: "(memberOf=cn=admins,dc=example,dc=org)",
        group_base: "", starttls: true, recheck_seconds: 3600, locked: { user_filter: true }, bind_password_set: true, bind_password_from: "saved",
        can_save_password: true, has_saved_settings: true, saved_by: "koree",
        ca_cert: "-----BEGIN CERTIFICATE-----\nMIIBfake\n-----END CERTIFICATE-----",
        ca_certs: [{ subject: "Example Directory CA", issuer: "Example Directory CA", not_after: "2027-06-30T12:00:00Z", is_ca: true, names: [] }] });
    }
    if (path === "/admin/ldap/settings/browse") {
      const b = route.request().postDataJSON();
      ldapSettingsCalls.push({ method: "BROWSE", body: b });
      if (b.user_base === "ou=broken") return json({ error: "could not connect: connection refused" }, 502);
      return json({ groups: [{ dn: "cn=admins,ou=groups,dc=example,dc=org", name: "admins", members: 2 }, { dn: "cn=irc,ou=groups,dc=example,dc=org", name: "irc", members: 14 }],
        fields: ["cn", "displayName", "mail", "sAMAccountName", "uid"], sample_size: 14, group_base: "dc=example,dc=org" });
    }
    if (path === "/admin/ldap/settings/test") {
      const b = route.request().postDataJSON();
      ldapSettingsCalls.push({ method: "TEST", body: b });
      if (/BEGIN PRIVATE KEY/.test(b.ca_cert || "")) return json({ error: "the directory's certificate: that is a private key. Never paste a private key here; paste only the certificate (-----BEGIN CERTIFICATE-----)" }, 400);
      return json(b.username === "carol"
        ? { connected: true, bound: true, found: true, dn: "uid=carol,ou=people,dc=example,dc=org", admin: false }
        : { connected: true, bound: true });
    }
    // Moving a local account to the directory. `move` is what the server offers this person.
    if (path === "/profile/directory-move") {
      if (route.request().method() === "POST") {
        const b = route.request().postDataJSON();
        moveCalls.push({ what: "mine", body: b });
        if (b.local_password === "wrong") return json({ error: "your current KoreChat password is not right" }, 403);
        return json({ status: "moved", message: "Your account now signs in with your directory password. Sign in again." });
      }
      return json(move || { available: false, reason: "off", role_changes: false, last_local_admin: false });
    }
    if (path === "/admin/ldap/move") {
      if (route.request().method() === "POST") {
        const b = route.request().postDataJSON();
        moveCalls.push({ what: "admin", body: b });
        return json({ moved: ["ann", "dee"], skipped: [{ username: "ben", reason: "not found in the directory" }] });
      }
      return json({ truncated: false, accounts: [
        { id: "u1", username: "koree", display_name: "Koree", role: "admin", status: "found", role_after: "admin", self: true, last_local_admin: true, disabled: false },
        { id: "m1", username: "ann", display_name: "Ann", role: "user", status: "found", role_after: "user", self: false, last_local_admin: false, disabled: false },
        { id: "m2", username: "ben", display_name: "Ben", role: "user", status: "not_found", self: false, last_local_admin: false, disabled: false },
        { id: "m3", username: "cy", display_name: "Cy", role: "user", status: "not_allowed", self: false, last_local_admin: false, disabled: false },
        { id: "m4", username: "dee", display_name: "Dee", role: "admin", status: "found", role_after: "user", self: false, last_local_admin: false, disabled: false },
        { id: "m5", username: "eve", display_name: "Eve", role: "user", status: "error", detail: "the directory could not be reached", self: false, last_local_admin: false, disabled: true },
      ] });
    }
    // Passkeys, when a test asks for them: { available, allowed, max, list, beginError, loginFails }
    if (path === "/auth/passkeys/config") return json({ available: !!(passkeys && passkeys.available) });
    if (passkeys && path === "/auth/passkeys/login/begin") {
      passkeyCalls.push({ what: "login-begin" });
      return json({ session: "S1", options: { publicKey: { challenge: "AQID", userVerification: "required", timeout: 60000 } } });
    }
    if (passkeys && path === "/auth/passkeys/login/finish") {
      passkeyCalls.push({ what: "login-finish", session: new URL(route.request().url()).searchParams.get("session"), answer: route.request().postDataJSON() });
      return passkeys.loginFails ? json({ error: "passkey sign-in failed" }, 401) : json(user);
    }
    if (passkeys && path.startsWith("/profile/passkeys")) {
      const m = route.request().method(), id = path.split("/")[3];
      if (m === "GET") return json({ available: passkeys.available, allowed: passkeys.allowed, directory: !!passkeys.directory, max: passkeys.max, passkeys: passkeys.list });
      if (path === "/profile/passkeys/begin") {
        passkeyCalls.push({ what: "register-begin", body: route.request().postDataJSON() });
        if (passkeys.beginError) return json({ error: passkeys.beginError }, 403);
        return json({ options: { publicKey: { challenge: "AQID", rp: { id: "localhost", name: "KoreChat" }, user: { id: "BAUG", name: "alice", displayName: "Alice" },
          pubKeyCredParams: [{ type: "public-key", alg: -7 }], excludeCredentials: [{ type: "public-key", id: "Bw" }], authenticatorSelection: { residentKey: "required", userVerification: "required" } } } });
      }
      if (path === "/profile/passkeys/finish") {
        const name = new URL(route.request().url()).searchParams.get("name");
        passkeyCalls.push({ what: "register-finish", name, answer: route.request().postDataJSON() });
        const p = { id: "pk" + (passkeys.list.length + 1), name, created_at: "2026-12-06T10:00:00Z", last_used_at: null, synced: false };
        passkeys.list.push(p);
        return json(p, 201);
      }
      if (m === "PATCH") {
        const body = route.request().postDataJSON();
        passkeyCalls.push({ what: "rename", id, body });
        const p = passkeys.list.find(x => x.id === id);
        if (p) p.name = body.name;
        return json({ name: body.name });
      }
      if (m === "DELETE") {
        passkeyCalls.push({ what: "remove", id });
        passkeys.list = passkeys.list.filter(x => x.id !== id);
        return json({ status: "removed" });
      }
    }
    if (path === "/profile/avatar-sharing") {
      if (route.request().method() === "PUT") {
        const b = route.request().postDataJSON();
        avatarShareCalls.push(b);
        shareState = b.share;
      }
      return json({ available: shareAvailable, share: shareState });
    }
    if (path === "/notify-prefs") {
      if (route.request().method() === "PUT") { notifyPrefsPuts.push(route.request().postDataJSON().prefs); return json({ ok: true }); }
      return json({ found: false });
    }
    if (path === "/push/config") {
      return json(pushOff ? { enabled: false, reason: "Push notifications are not set up on this server." }
        : { enabled: true, public_key: "BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAE", max_devices: 10 });
    }
    if (path === "/push/subscription") {
      const m = route.request().method();
      pushCalls.push({ method: m, body: route.request().postDataJSON() });
      return json({ ok: true });
    }
    if (path === "/push/test") {
      pushCalls.push({ method: "TEST", body: route.request().postDataJSON() });
      return json(pushTestGone ? { ok: false, gone: true, error: "The browser's push service no longer knows this device. Turn push notifications off and on again." } : { ok: true });
    }
    if (path === "/backup/export" || path === "/admin/backup/export") {
      backupCalls.push({ kind: "export", admin: path.startsWith("/admin"), body: route.request().postDataJSON() });
      return route.fulfill({ status: 200, contentType: "application/gzip",
        headers: { "Content-Disposition": 'attachment; filename="korechat-test-2026-12-05.korechat-backup.gz"' }, body: "backup-bytes" });
    }
    if (path === "/backup/restore" || path === "/admin/backup/restore") {
      const raw = route.request().postData() || "";
      const field = n => (new RegExp(`name="${n}"\\r\\n\\r\\n([^\\r]*)`).exec(raw) || [])[1];
      const call = { kind: "restore", admin: path.startsWith("/admin"), dry: field("dry_run") === "true", passphrase: field("passphrase"),
        history: field("history"), apply: field("apply_settings"), existing: field("existing_users"),
        fileLast: raw.lastIndexOf('name="file"') > raw.lastIndexOf('name="passphrase"') };
      backupCalls.push(call);
      if (call.passphrase === "wrong-wrong-wrong") return json({ error: "the passphrase is wrong, or one is needed" }, 400);
      return json({ scope: call.admin ? "instance" : "user", created_at: "2026-11-01T10:00:00Z", file_has_history: true, file_has_secrets: true, dry_run: call.dry,
        accounts_created: call.admin ? 2 : 0, accounts_skipped: call.admin ? 1 : 0, networks_created: 1, networks_matched: 1, messages_added: 1200, messages_already_there: 3,
        saved_added: 1, settings_applied: call.apply === "true", directory_settings_applied: call.admin && call.apply === "true",
        warnings: ["2 records referred to a network that is not in the file and were left out"] });
    }
    if (path === "/admin/ldap/recheck") {
      recheckCalls.push(route.request().url());
      const force = route.request().url().includes("force=1");
      return json(force
        ? { at: new Date().toISOString(), checked: 4, confirmed: 1, disabled: ["ann", "ben", "cat"], enabled: [], would_disable: [], held: false, unavailable: false, unsure: 0 }
        : { at: new Date().toISOString(), checked: 4, confirmed: 1, disabled: [], enabled: [], would_disable: ["ann", "ben", "cat"], held: true, unavailable: false, unsure: 0 });
    }
    if (path === "/admin/ldap/test") {
      const who = route.request().postDataJSON()?.username;
      return json(who === "carol"
        ? { connected: true, bound: true, found: true, dn: "uid=carol,ou=people,dc=example,dc=org", admin: false }
        : who ? { connected: true, bound: true, found: false } : { connected: true, bound: true });
    }
    if (path === "/setup") return json({ needed: false });
    if (path === "/auth/me") return authed ? json({ ...user, theme }) : json({ error: "unauthorized" }, 401);
    if (path === "/networks") return json(networks);
    return json([]);
  });

  await page.routeWebSocket(/\/ws/, ws => {
    const id = new URL(ws.url()).searchParams.get("network");
    const p = plan[id];
    const net = networks.find(n => n.id === id);
    if (!p || !net) return ws.close();
    const t = (m) => new Date(Date.now() - m * 60000).toISOString();
    const send = l => ws.send(l + "\r\n");
    // Nicks that exist on the fake network. A message to anyone else gets 401.
    const online = new Set(["alice", "bob", "chanserv", "nickserv", "betamax", "amethbot", "koree"]);
    ws.onMessage(raw => {
      for (const line of String(raw).split(/\r?\n/).filter(Boolean)) {
        const pm = line.match(/^PRIVMSG \S+ :(.*)$/i);
        if (pm) sentLines.push(pm[1]);
        // UnrealIRCd's clones and plainusers modules, as a real server answered:
        // one notice per clone ("IP (nick!user@host)") and a count, and a notice for plainusers.
        // A command some server module adds, and one nobody has.
        // IRCv3 metadata as the older UnrealIRCd module answers it: LIST gives 761
        // lines and 762, GET is not a subcommand it has, SET to a key it forbids fails.
        const mm = line.match(/^METADATA (\S+) (\S+)\s*(\S*)/i);
        if (mm) {
          sentCommands.push(line);
          const [, target, sub, key] = mm;
          if (/^LIST$/i.test(sub)) {
            send(`:irc.test 761 koree ${target} avatar * :https://irc.test/avatars/me.jpg?v=1`);
            send(`:irc.test 761 koree ${target} status visible-to-all :away for lunch`);
            send(`:irc.test 762 koree :end of metadata`);
          } else if (/^SET$/i.test(sub) && key === "secret") send(`:irc.test FAIL METADATA KEY_NO_PERMISSION ${target} secret :You may not set that key`);
          else if (/^SET$/i.test(sub)) send(`:irc.test 761 koree ${target} ${key} * :${line.replace(/^[^:]*:/, "")}`);
          else send(`:irc.test FAIL METADATA INVALID_SUBCOMMAND ${sub} :invalid metadata subcommand`);
          continue;
        }
        // Updates nobody asked for, such as other people's avatars arriving.
        if (/^MDNOISE\b/i.test(line)) {
          send(`:irc.test METADATA bob avatar * :https://irc.test/avatars/bob.jpg?v=1`);
          send(`:irc.test 761 koree alice avatar * :https://irc.test/avatars/alice.jpg?v=1`);
          send(`:betamax!b@host.example PRIVMSG #ameth :noise done`);
          continue;
        }
        const um = line.match(/^(SPEEDTEST|FROBNICATE|DIE)\b(.*)$/i);
        if (um) {
          sentCommands.push(line);
          if (/^SPEEDTEST$/i.test(um[1])) send(`:irc.test NOTICE koree :Speed test: 1 Gbit/s`);
          else send(`:irc.test 421 koree ${um[1].toUpperCase()} :Unknown command`);
          continue;
        }
        const cm = line.match(/^(CLONES|PLAINUSERS)\b/i);
        if (cm) {
          sentCommands.push(line);
          if (cm[1].toUpperCase() === "CLONES" && /^CLONES\s*$/i.test(line)) {
            // Help text as numerics, with formatting codes, a stray control character
            // and indented examples.
            for (const l of ["\x02*** Help on /clones ***\x02", "Gives you a list of clones.", "\x02Syntax:\x02", "CLONES <min-num-of-sessions|nickname> [server]\x04", "Examples:", " /clones 2", " \x034Lists local clones having two or more sessions\x03"]) {
              send(`:irc.test 705 koree clones :${l}`);
            }
          } else if (cm[1].toUpperCase() === "CLONES") {
            for (const n of ["AmethBot", "AmethRelay", "kasabot"]) send(`:irc.test NOTICE koree :139.94.6.85 (${n}!${n.toLowerCase()}@139.94.6.85)`);
            send(`:irc.test NOTICE koree :3 clones found`);
          } else {
            send(`:irc.test NOTICE koree :[plainusers] Found: sig11`);
          }
          continue;
        }
        const wm = line.match(/^WHOIS (\S+)/i);
        if (wm) {
          const n = wm[1];
          if (!online.has(n.toLowerCase())) { send(`:irc.test 401 koree ${n} :No such nick/channel`); send(`:irc.test 318 koree ${n} :End of /WHOIS list.`); continue; }
          send(`:irc.test 311 koree ${n} ${n.toLowerCase()} host.example * :${n === "alice" ? "Alice Example" : n}`);
          send(`:irc.test 319 koree ${n} :@#ameth +#korechat`);
          send(`:irc.test 312 koree ${n} irc.test :Test Server`);
          if (n === "alice") send(`:irc.test 330 koree ${n} alice_acct :is logged in as`);
          if (n === "alice") send(`:irc.test 301 koree ${n} :out for lunch`);
          send(`:irc.test 671 koree ${n} :is using a secure connection`);
          send(`:irc.test 317 koree ${n} 7800 1700000000 :seconds idle, signon time`);
          send(`:irc.test 318 koree ${n} :End of /WHOIS list.`);
          continue;
        }
        if (line.startsWith("@")) tagLines.push(line);
        const ed = line.match(/^@(\S*\+draft\/edit=\S+) PRIVMSG (\S+) :(.*)$/);
        if (ed) { send(`@${ed[1]};msgid=edit-${Date.now()};time=${new Date().toISOString()} :koree!k@h PRIVMSG ${ed[2]} :${ed[3]}`); continue; }
        const rd = line.match(/^REDACT (\S+) (\S+)/);
        if (rd) { tagLines.push(line); send(`@time=${new Date().toISOString()} :koree!k@h REDACT ${rd[1]} ${rd[2]}`); continue; }
        const tg = line.match(/^@(\S+) TAGMSG (\S+)/i);
        if (tg) {
          // A server that relays tags echoes them back with the sender's name.
          if (/\+draft\/(un)?react=/.test(tg[1])) send(`@${tg[1]};time=${new Date().toISOString()} :koree!k@h TAGMSG ${tg[2]}`);
          continue;
        }
        if (/^ISON kc-reminder-test$/i.test(line)) {
          send(`:*bnc* NOTICE * :reminder:{"id":9,"target":"#ameth","msgid":"story1","nick":"kavey","text":"worth a read"}`);
          continue;
        }
        const m = line.replace(/^@\S+ /, "").match(/^(ISON|PRIVMSG) (\S+)/i);
        if (!m) continue;
        const nick = m[2], isOn = online.has(nick.toLowerCase());
        if (m[1].toUpperCase() === "ISON") send(`:irc.test 303 koree :${isOn ? nick : ""}`);
        else if (!nick.startsWith("#") && !isOn) send(`:irc.test 401 koree ${nick} :No such nick/channel`);
      }
    });
    send(`:*bnc* NOTICE * :status:${net.status}`);
    if (net.status === "connected") {
      send(`:*bnc* NOTICE * :caps:${caps}`);
      send(`:*bnc* NOTICE * :offered:${offered}`);
      send(`:irc.test 001 koree :Welcome to ${net.name}`);
      send(`:irc.test METADATA alice avatar * :https://avatars.test/alice.png`);
      send(`:irc.test 005 koree CHANTYPES=#& PREFIX=(qaohv)~&@%+ NETWORK=${net.name} :are supported`);
      p.channels.forEach((c, i) => {
        send(`:koree!k@h JOIN ${c}`);
        send(`:irc.test 332 koree ${c} :Topic for ${c}`);
        send(`:irc.test 353 koree = ${c} :~koree @ChanServ +bob alice ghost`);
        send(`:irc.test 366 koree ${c} :End of /NAMES list.`);
        send(`@time=${t(120 - i)} :bob!b@h PRIVMSG ${c} :earlier message in ${c}`);
      });
      if (id === "n1") {
        const day = (d, h, m) => { const x = new Date(); x.setDate(x.getDate() - d); x.setHours(h, m, 0, 0); return x.toISOString(); };
        const M = (when, nick, text) => send(`@time=${when} :${nick}!u@h PRIVMSG #ameth :${text}`);
        const E = (when, line) => send(`@time=${when} ${line}`);
        M(day(3, 9, 41), "koree", "@kavey They released v5.0.0 of Mastodon today, so I updated to that.");
        M(day(3, 9, 42), "koree", "Let me know if anything is broken.");
        M(day(3, 11, 46), "baka", "If you never encrypt anything you won't have to move to post quantum cryptography *taps forehead*");
        M(day(3, 13, 12), "koree", "yeah, fuck it");
        E(day(2, 20, 35), ":koree!k@h QUIT :Connection closed");
        E(day(2, 20, 35), ":koree!k@h JOIN #ameth");
        E(day(2, 20, 35), ":ChanServ!c@h MODE #ameth +qo koree koree");
        M(day(2, 22, 3), "koree", "feh");
        M(day(2, 22, 3), "koree", "stayed at the ER with Xavier all day");
        M(day(2, 22, 3), "koree", "he couldn't keep any food or water down, all good now. All ulcerative colitis related, so we are adjusting his meds again and hoping for the best this time around");
        E(day(1, 7, 57), ":koree!k@h QUIT :Connection closed");
        E(day(1, 7, 57), ":koree!k@h JOIN #ameth");
        E(day(1, 7, 57), ":ChanServ!c@h MODE #ameth +qo koree koree");
        M(day(1, 8, 55), "Kavey", "koree: did the mastodon update finish cleanly?");
        M(day(1, 8, 56), "koree", "yep, all good here");
        send(`@time=${day(1, 8, 57)} :koree!k@h PRIVMSG #ameth :\x01ACTION waves at the room\x01`);
        M(day(1, 8, 58), "sig11", "see https://example.org/a/very/long/link/that/should/not/break/the/layout/of/the/message/area/on/a/small/phone/screen?with=query&and=more");
        // Wide things a phone has to cope with: one word with no spaces, a long path, a long code line.
        M(day(1, 9, 3), "sig11", "https://pics.test/wide.png");
        M(day(1, 9, 4), "sig11", "w".repeat(220));
        M(day(1, 9, 4), "sig11", "/usr/local/lib/python3.12/site-packages/some_package/with/a/very/deeply/nested/directory/structure/file_name_that_never_ends.py");
        M(day(1, 9, 4), "sig11", "run `" + "a_very_long_command_without_any_spaces_".repeat(6) + "` now");
        M(day(1, 9, 5), "bob", "formatting: \x02bold words\x02 and \x1Ditalic words\x1D and \x034red words\x03 done");
        send(`@time=${day(1, 9, 8)};msgid=story1 :kavey!u@h PRIVMSG #ameth :worth a read https://news.test/story/42`);
        send(`@time=${day(1, 9, 9)};msgid=story2;+draft/reply=story1 :bob!u@h PRIVMSG #ameth :agreed, good read`);
        send(`@time=${day(1, 9, 10)};msgid=own1 :koree!k@h PRIVMSG #ameth :a typo hear`);
        send(`@time=${day(1, 9, 11)};msgid=own2 :koree!k@h PRIVMSG #ameth :please remove me`);
      }
      p.dms.forEach((d, i) => {
        send(`@time=${t(90 - i)} :${d}!d@h PRIVMSG koree :hello from ${d}`);
      });
    }
    if (net.status !== "connected") return;
    send(`:*bnc* NOTICE * :replay-done nick:koree`);
    if (id === "n1") setTimeout(() => send(`@+typing=active :bob!b@h TAGMSG #ameth`), 1000);
    setTimeout(() => {
      p.live.forEach(([target, from, text], i) => {
        const to = target.startsWith("#") ? target : "koree";
        send(`@time=${t(0)} :${from}!f@h PRIVMSG ${to} :${text}`);
      });
    }, 400);
  });
}
