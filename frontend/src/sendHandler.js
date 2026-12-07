import { STATUS_CHAN, isChanName } from "./state.js";
import { CMDS } from "./commands.js";
import { describeCaps } from "./capsReport.js";
import { describeViewport, measureViewport } from "./viewportReport.js";
import { passThrough, clonesProblem } from "./serverCommands.js";
import { buildMetadata, expectMetadata } from "./metadataCmd.js";

export function handleSendText(c, text) {
  const { checkNick, activeNet, networksRef, myNickRef, connections, activeChanName, ensureChan, addSys, dispatch, reconnectNetwork, disconnectNetwork, loadChannelHistory } = c;
    const netId = activeNet;
    // Read live values from refs, not stale closure state
    const nets  = networksRef.current;
    const nicks = myNickRef.current;
    const net   = netId ? nets[netId] : null;
    const conn  = netId ? connections.current[netId] : null;
    const me    = netId ? (nicks[netId]||"") : "";
    const chan  = activeChanName;

    const sys = t => {
      const destChan = chan || STATUS_CHAN;
      if (netId) { ensureChan(netId, destChan); addSys(netId, destChan, t); }
    };

    // Sends plain text to the open channel or conversation.
    const sendMessage = () => {
      if (!conn?.ready) { sys("Not connected. Type /connect to connect."); return; }
      if (!chan||chan===STATUS_CHAN) { sys("Join a channel first (/join #channel)."); return; }
      // A reply names the message it answers; it only applies in the window it was started in.
      const rp = c.replyRef?.current;
      const replyTo = rp && rp.netId===netId && rp.chan===chan ? rp.msgid : "";
      conn.send(`${replyTo?`@+draft/reply=${replyTo} `:""}PRIVMSG ${chan} :${text}`);
      dispatch({ type:"ADD_MSG", netId, chan, msg:{
        type:"message", nick:me, text, time:new Date().toISOString(), id:Math.random().toString(36), replyTo
      }});
      if (replyTo) c.clearReply?.();
    };

    if (!text.startsWith("/")) { sendMessage(); return; }

    const space=text.indexOf(" ");
    const cmd  =(space===-1?text:text.slice(0,space)).toLowerCase();
    const rest = space===-1?"":text.slice(space+1).trim();
    const args = rest?rest.split(/\s+/):[];

    switch (cmd) {
      case "/connect":
        if (!netId) { sys("No network selected."); break; }
        reconnectNetwork(net);
        break;

      case "/disconnect":
        if (!netId) { sys("No network selected."); break; }
        disconnectNetwork(netId);
        break;

      case "/reconnect":
        if (!netId) break;
        disconnectNetwork(netId);
        setTimeout(() => reconnectNetwork(networksRef.current[netId]), 800);
        break;

      case "/join": {
        if (!conn?.ready) { sys("Not connected. Type /connect first."); break; }
        const target=args[0]?(isChanName(args[0])?args[0]:"#"+args[0]):null;
        if (!target) { sys("Usage: /join #channel"); break; }
        conn.send(`JOIN ${target}`);
        break;
      }

      case "/part": case "/leave": {
        if (!conn?.ready) { sys("Not connected."); break; }
        const target=chan&&chan!==STATUS_CHAN?chan:args[0];
        if (!target) { sys("Usage: /part [reason]"); break; }
        conn.send(`PART ${target} :${rest||"Leaving"}`);
        break;
      }

      case "/close":
        if (chan&&netId) dispatch({ type:"CHAN_PART", netId, chan });
        break;

      case "/msg": case "/query": {
        if (!conn?.ready) { sys("Not connected."); break; }
        if (args.length<1) { sys("Usage: /msg <nick> [message]"); break; }
        const [tgt,...mp]=args;
        ensureChan(netId,tgt);
        dispatch({ type:"SET_ACTIVE_CHAN", netId, chan:tgt });
        loadChannelHistory(netId, tgt); // load DM history
        if (!isChanName(tgt) && mp.length===0) checkNick(netId, tgt); // say so if they are not online
        if (mp.length>0) {
          const msgText=mp.join(" ");
          conn.send(`PRIVMSG ${tgt} :${msgText}`);
          dispatch({ type:"ADD_MSG", netId, chan:tgt, msg:{
            type:"message", nick:me, text:msgText, time:new Date().toISOString(), id:Math.random().toString(36)
          }});
        }
        break;
      }

      case "/me": {
        if (!conn?.ready) { sys("Not connected."); break; }
        if (!chan||chan===STATUS_CHAN) { sys("Join a channel first."); break; }
        if (!rest) { sys("Usage: /me <action>"); break; }
        conn.send(`PRIVMSG ${chan} :\x01ACTION ${rest}\x01`);
        dispatch({ type:"ADD_MSG", netId, chan, msg:{
          type:"message", nick:me, text:`* ${me} ${rest}`, time:new Date().toISOString(), id:Math.random().toString(36)
        }});
        break;
      }

      case "/notice":
        if (!conn?.ready||args.length<2) { sys("Usage: /notice <nick|#chan> <text>"); break; }
        conn.send(`NOTICE ${args[0]} :${args.slice(1).join(" ")}`);
        break;

      case "/nick":
        if (!conn?.ready) { sys("Not connected."); break; }
        if (!args[0]) { sys("Usage: /nick <newnick>"); break; }
        conn.send(`NICK ${args[0]}`);
        break;

      case "/oper": {
        if (!conn?.ready) { sys("Not connected."); break; }
        if (args.length < 2) { sys("Usage: /oper <name> <password>"); break; }
        conn.send(`OPER ${args[0]} ${args.slice(1).join(" ")}`);
        sys(`→ OPER sent for ${args[0]}`);
        break;
      }

      case "/away":
        if (!conn?.ready) { sys("Not connected."); break; }
        conn.send(rest?`AWAY :${rest}`:"AWAY");
        break;

      case "/back":
        if (conn?.ready) conn.send("AWAY");
        break;

      case "/topic": {
        if (!conn?.ready) { sys("Not connected."); break; }
        const target=chan&&chan!==STATUS_CHAN?chan:args[0];
        if (!target) { sys("Usage: /topic [text]"); break; }
        conn.send(rest&&chan!==STATUS_CHAN?`TOPIC ${target} :${rest}`:`TOPIC ${target}`);
        break;
      }

      case "/kick": {
        if (!conn?.ready) { sys("Not connected."); break; }
        if (!args[0]) { sys("Usage: /kick <nick> [reason]"); break; }
        const target=chan&&chan!==STATUS_CHAN?chan:null;
        if (!target) { sys("/kick must be used in a channel."); break; }
        conn.send(`KICK ${target} ${args[0]} :${args.slice(1).join(" ")||"Kicked"}`);
        break;
      }

      case "/ban": {
        if (!conn?.ready||!args[0]) { sys("Usage: /ban <mask>"); break; }
        const target=chan&&chan!==STATUS_CHAN?chan:null;
        if (!target) { sys("/ban must be used in a channel."); break; }
        conn.send(`MODE ${target} +b ${args[0]}`);
        break;
      }

      case "/unban": {
        if (!conn?.ready||!args[0]) { sys("Usage: /unban <mask>"); break; }
        const target=chan&&chan!==STATUS_CHAN?chan:null;
        if (!target) break;
        conn.send(`MODE ${target} -b ${args[0]}`);
        break;
      }

      case "/kickban": {
        if (!conn?.ready) { sys("Not connected."); break; }
        if (!args[0]) { sys("Usage: /kickban <nick> [reason]"); break; }
        const target=chan&&chan!==STATUS_CHAN?chan:null;
        if (!target) { sys("/kickban must be used in a channel."); break; }
        conn.send(`MODE ${target} +b ${args[0]}!*@*`);
        conn.send(`KICK ${target} ${args[0]} :${args.slice(1).join(" ")||"Kicked"}`);
        break;
      }

      case "/op": {
        if (!conn?.ready) { sys("Not connected."); break; }
        if (!args[0]) { sys("Usage: /op <nick> [nick2 ...]"); break; }
        const target=chan&&chan!==STATUS_CHAN?chan:null;
        if (!target) { sys("/op must be used in a channel."); break; }
        const nicks=args; const flags="+"+("o".repeat(nicks.length));
        conn.send(`MODE ${target} ${flags} ${nicks.join(" ")}`);
        break;
      }

      case "/deop": {
        if (!conn?.ready) { sys("Not connected."); break; }
        if (!args[0]) { sys("Usage: /deop <nick> [nick2 ...]"); break; }
        const target=chan&&chan!==STATUS_CHAN?chan:null;
        if (!target) { sys("/deop must be used in a channel."); break; }
        const nicks=args; const flags="-"+("o".repeat(nicks.length));
        conn.send(`MODE ${target} ${flags} ${nicks.join(" ")}`);
        break;
      }

      case "/voice": {
        if (!conn?.ready) { sys("Not connected."); break; }
        if (!args[0]) { sys("Usage: /voice <nick> [nick2 ...]"); break; }
        const target=chan&&chan!==STATUS_CHAN?chan:null;
        if (!target) { sys("/voice must be used in a channel."); break; }
        const nicks=args; const flags="+"+("v".repeat(nicks.length));
        conn.send(`MODE ${target} ${flags} ${nicks.join(" ")}`);
        break;
      }

      case "/devoice": {
        if (!conn?.ready) { sys("Not connected."); break; }
        if (!args[0]) { sys("Usage: /devoice <nick> [nick2 ...]"); break; }
        const target=chan&&chan!==STATUS_CHAN?chan:null;
        if (!target) { sys("/devoice must be used in a channel."); break; }
        const nicks=args; const flags="-"+("v".repeat(nicks.length));
        conn.send(`MODE ${target} ${flags} ${nicks.join(" ")}`);
        break;
      }

      case "/halfop": {
        if (!conn?.ready) { sys("Not connected."); break; }
        if (!args[0]) { sys("Usage: /halfop <nick> [nick2 ...]"); break; }
        const target=chan&&chan!==STATUS_CHAN?chan:null;
        if (!target) { sys("/halfop must be used in a channel."); break; }
        const nicks=args; const flags="+"+("h".repeat(nicks.length));
        conn.send(`MODE ${target} ${flags} ${nicks.join(" ")}`);
        break;
      }

      case "/dehalfop": {
        if (!conn?.ready) { sys("Not connected."); break; }
        if (!args[0]) { sys("Usage: /dehalfop <nick> [nick2 ...]"); break; }
        const target=chan&&chan!==STATUS_CHAN?chan:null;
        if (!target) { sys("/dehalfop must be used in a channel."); break; }
        const nicks=args; const flags="-"+("h".repeat(nicks.length));
        conn.send(`MODE ${target} ${flags} ${nicks.join(" ")}`);
        break;
      }

      case "/mode":
        if (!conn?.ready) { sys("Not connected."); break; }
        conn.send(rest?`MODE ${rest}`:`MODE ${chan&&chan!==STATUS_CHAN?chan:me}`);
        break;

      case "/invite": {
        if (!conn?.ready||!args[0]) { sys("Usage: /invite <nick> [#channel]"); break; }
        const target=args[1]||(chan!==STATUS_CHAN?chan:"");
        if (!target) { sys("Usage: /invite <nick> <#channel>"); break; }
        conn.send(`INVITE ${args[0]} ${target}`);
        break;
      }

      case "/whois":
        if (!conn?.ready) { sys("Not connected."); break; }
        if (!args[0]) { sys("Usage: /whois <nick>"); break; }
        conn.send(`WHOIS ${args[0]}`);
        ensureChan(netId, args[0]);
        dispatch({ type:"SET_ACTIVE_CHAN", netId, chan:args[0] });
        break;

      case "/who": {
        if (!conn?.ready) { sys("Not connected."); break; }
        const target=args[0]||(chan&&chan!==STATUS_CHAN?chan:"");
        if (!target) { sys("Usage: /who <#channel|nick>"); break; }
        conn.send(`WHO ${target}`);
        break;
      }

      case "/names": {
        if (!conn?.ready) break;
        const target=args[0]||(chan&&chan!==STATUS_CHAN?chan:"");
        if (target) conn.send(`NAMES ${target}`);
        break;
      }

      case "/list":
        if (!conn?.ready) { sys("Not connected."); break; }
        conn.send(args[0]?`LIST ${args[0]}`:"LIST");
        ensureChan(netId,STATUS_CHAN);
        dispatch({ type:"SET_ACTIVE_CHAN", netId, chan:STATUS_CHAN });
        break;

      case "/whowas":
        if (!conn?.ready) { sys("Not connected."); break; }
        if (!args[0]) { sys("Usage: /whowas <nick>"); break; }
        conn.send(`WHOWAS ${args[0]}`);
        ensureChan(netId,STATUS_CHAN);
        dispatch({ type:"SET_ACTIVE_CHAN", netId, chan:STATUS_CHAN });
        break;

      case "/stats":
        if (!conn?.ready) { sys("Not connected."); break; }
        conn.send(rest?`STATS ${rest}`:"STATS");
        ensureChan(netId,STATUS_CHAN);
        dispatch({ type:"SET_ACTIVE_CHAN", netId, chan:STATUS_CHAN });
        break;

      case "/links":
        if (!conn?.ready) { sys("Not connected."); break; }
        conn.send(args[0]?`LINKS ${args[0]}`:"LINKS");
        ensureChan(netId,STATUS_CHAN);
        dispatch({ type:"SET_ACTIVE_CHAN", netId, chan:STATUS_CHAN });
        break;

      case "/clones": {
        // The server's CLONES command (UnrealIRCd third/clones): a number of
        // sessions, or a nick, and optionally which server to ask.
        if (!conn?.ready) { sys("Not connected."); break; }
        const why = clonesProblem(args);
        if (why) { sys(why); break; }
        conn.send(args.length?`CLONES ${args.join(" ")}`:"CLONES"); // alone: the module shows its own help
        ensureChan(netId,STATUS_CHAN);
        dispatch({ type:"SET_ACTIVE_CHAN", netId, chan:STATUS_CHAN });
        break;
      }

      case "/plainusers":
        // UnrealIRCd third/plainusers: operators list users not on TLS.
        if (!conn?.ready) { sys("Not connected."); break; }
        conn.send(rest?`PLAINUSERS ${rest}`:"PLAINUSERS");
        ensureChan(netId,STATUS_CHAN);
        dispatch({ type:"SET_ACTIVE_CHAN", netId, chan:STATUS_CHAN });
        break;

      case "/time":
        if (!conn?.ready) { sys("Not connected."); break; }
        conn.send(args[0]?`TIME ${args[0]}`:"TIME");
        break;

      case "/version":
        if (!conn?.ready) { sys("Not connected."); break; }
        conn.send(args[0]?`VERSION ${args[0]}`:"VERSION");
        break;

      case "/info":
        if (!conn?.ready) { sys("Not connected."); break; }
        conn.send(args[0]?`INFO ${args[0]}`:"INFO");
        ensureChan(netId,STATUS_CHAN);
        dispatch({ type:"SET_ACTIVE_CHAN", netId, chan:STATUS_CHAN });
        break;

      case "/motd":
        if (!conn?.ready) { sys("Not connected."); break; }
        conn.send(args[0]?`MOTD ${args[0]}`:"MOTD");
        ensureChan(netId,STATUS_CHAN);
        dispatch({ type:"SET_ACTIVE_CHAN", netId, chan:STATUS_CHAN });
        break;

      case "/lusers":
        if (!conn?.ready) { sys("Not connected."); break; }
        conn.send("LUSERS");
        break;

      case "/map":
        if (!conn?.ready) { sys("Not connected."); break; }
        conn.send("MAP");
        ensureChan(netId,STATUS_CHAN);
        dispatch({ type:"SET_ACTIVE_CHAN", netId, chan:STATUS_CHAN });
        break;

      case "/ping":
        if (!conn?.ready) { sys("Not connected."); break; }
        if (!args[0]) { sys("Usage: /ping <nick|server>"); break; }
        conn.send(`PING ${args[0]}`);
        sys(`→ PING ${args[0]}`);
        break;

      case "/ctcp": {
        if (!conn?.ready) { sys("Not connected."); break; }
        if (args.length < 2) { sys("Usage: /ctcp <nick> <command> [args]"); break; }
        const ctcpCmd=args[1].toUpperCase();
        const ctcpArgs=args.slice(2).join(" ");
        conn.send(`PRIVMSG ${args[0]} :\x01${ctcpCmd}${ctcpArgs?" "+ctcpArgs:""}\x01`);
        sys(`→ CTCP ${ctcpCmd} to ${args[0]}`);
        break;
      }

      case "/ignore": {
        if (!args[0]) { sys("Usage: /ignore <nick>"); break; }
        // Store ignores in component state via a custom event — client-side only
        window.dispatchEvent(new CustomEvent("irc-ignore", { detail:{ nick:args[0], add:true } }));
        sys(`Ignoring ${args[0]}`);
        break;
      }

      case "/unignore": {
        if (!args[0]) { sys("Usage: /unignore <nick>"); break; }
        window.dispatchEvent(new CustomEvent("irc-ignore", { detail:{ nick:args[0], add:false } }));
        sys(`No longer ignoring ${args[0]}`);
        break;
      }

      case "/quote": case "/raw":
        if (!conn?.ready) { sys("Not connected."); break; }
        if (!rest) { sys("Usage: /raw <IRC command>"); break; }
        conn.send(rest);
        sys(`→ ${rest}`);
        // A hand-typed METADATA command wants its answer shown too.
        if (/^metadata\s/i.test(rest) && netId && chan) expectMetadata(netId, chan);
        break;

      case "/metadata": {
        // IRCv3 user metadata. The server's answers are shown where this was typed.
        const info = c.capsInfo ? c.capsInfo(netId) : { acked: [] };
        const r = buildMetadata(args, rest, myNickRef.current[netId] || "", info.acked);
        if (r.error) { sys(r.error); break; }
        if (r.info) { sys(r.info); break; }
        if (!conn?.ready) { sys("Not connected."); break; }
        conn.send(r.line);
        sys(`→ ${r.line}`);
        expectMetadata(netId, chan);
        break;
      }

      case "/caps": {
        if (!netId) { sys("No network selected."); break; }
        const info = c.capsInfo ? c.capsInfo(netId) : { offered: [], acked: [] };
        describeCaps(info.offered, info.acked).forEach(sys);
        break;
      }

      case "/viewport":
        describeViewport(measureViewport()).forEach(sys);
        break;

      case "/clear":
        // Clear by flooding with an empty visual marker — simplest approach
        if (netId&&chan) addSys(netId,chan,"── cleared ──");
        break;

      case "/help":
        if (netId&&chan) {
          const specific=args[0]?CMDS["/"+args[0].replace(/^\//,"")]:null;
          if (specific) { addSys(netId,chan,`${cmd}: ${specific}`); }
          else Object.entries(CMDS).forEach(([c,d])=>addSys(netId,chan,`${c} — ${d}`));
        }
        break;

      default: {
        // Not one of ours: it may be a command the server added, so let the
        // server answer, unless it is really text or could do harm.
        const r = passThrough(cmd, rest);
        if (r.kind === "message") { sendMessage(); break; }
        if (r.kind === "refuse") { sys(r.why); break; }
        if (!conn?.ready) { sys("Not connected."); break; }
        conn.send(r.line);
        ensureChan(netId,STATUS_CHAN);
        dispatch({ type:"SET_ACTIVE_CHAN", netId, chan:STATUS_CHAN });
      }
    }
}
