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

// Input history as the server keeps it, seeded with an earlier session.
const history = { "n1|#ameth": ["last thing I typed", "an older line"] };
export const historyPosts = [];

export async function installFixture(page, { authed = true, theme = "dark" } = {}) {
  await page.route("**/api/v1/**", route => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace("/api/v1", "");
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
      const end = q.get("before") ? Number(q.get("before")) : ARCHIVE.length;
      const limit = Number(q.get("limit") || 100);
      const start = wanted ? Math.max(0, end - limit) : 0;
      const entries = wanted ? ARCHIVE.slice(start, end) : [];
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        entries, has_older: wanted && start > 0, has_newer: false,
        older_cursor: entries.length ? entries[0].cursor : "", newer_cursor: entries.length ? entries[entries.length - 1].cursor : "",
      }) });
    }
    const json = (body, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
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
        const m = line.match(/^(ISON|PRIVMSG) (\S+)/i);
        if (!m) continue;
        const nick = m[2], isOn = online.has(nick.toLowerCase());
        if (m[1].toUpperCase() === "ISON") send(`:irc.test 303 koree :${isOn ? nick : ""}`);
        else if (!nick.startsWith("#") && !isOn) send(`:irc.test 401 koree ${nick} :No such nick/channel`);
      }
    });
    send(`:*bnc* NOTICE * :status:${net.status}`);
    if (net.status === "connected") {
      send(`:irc.test 001 koree :Welcome to ${net.name}`);
      send(`:irc.test 005 koree CHANTYPES=#& PREFIX=(qaohv)~&@%+ NETWORK=${net.name} :are supported`);
      p.channels.forEach((c, i) => {
        send(`:koree!k@h JOIN ${c}`);
        send(`:irc.test 332 koree ${c} :Topic for ${c}`);
        send(`:irc.test 353 koree = ${c} :~koree @ChanServ +bob alice`);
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
      }
      p.dms.forEach((d, i) => {
        send(`@time=${t(90 - i)} :${d}!d@h PRIVMSG koree :hello from ${d}`);
      });
    }
    if (net.status !== "connected") return;
    send(`:*bnc* NOTICE * :replay-done nick:koree`);
    setTimeout(() => {
      p.live.forEach(([target, from, text], i) => {
        const to = target.startsWith("#") ? target : "koree";
        send(`@time=${t(0)} :${from}!f@h PRIVMSG ${to} :${text}`);
      });
    }, 400);
  });
}
