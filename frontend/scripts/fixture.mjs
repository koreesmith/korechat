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

export async function installFixture(page, { authed = true, theme = "dark" } = {}) {
  await page.route("**/api/v1/**", route => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "");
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
