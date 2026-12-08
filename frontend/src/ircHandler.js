import { numericText } from "./serverCommands.js";
import { offlineNotice, noSuchNickNotice, resolveNickCheck } from "./nickCheck.js";
import React from "react";
import { applyReactionTags } from "./reactions.js";
import { clearTyping, setTyping } from "./typing.js";
import { loadSaved, parseReminder } from "./saved.js";
import { STATUS_CHAN, isChanName, realMsgId } from "./state.js";
import { getNotifPermission } from "./config.js";
import { nickOf, parseIRC } from "./irc.js";
import { mentionsNick } from "./mentions.js";
import { shouldNotify } from "./notifyRules.js";
import { formatMetadataReply, isMetadataNumeric, metadataDone, metadataWindow } from "./metadataCmd.js";
import { parseMetadataLine, setExternalAvatar, setNetworkAvatars } from "./avatars.js";
import { API } from "./api.js";
import { failProfile, parseWhoisChannels, resolveProfile, wantsProfile } from "./profiles.js";

export function handleIrcLine(c, netId, raw) {
  const { isonRef, addSys, myNickRef, networksRef, channelsRef, dispatch, ensureChan, monitorUnsupportedRef, connections, motdBufRef, batchBufRef, defaultChansRef, replayDoneRef, loadChannelHistory, namesBufRef, loadServerHistory, notifPrefsRef, whoisBufRef, isMutedRef } = c;
    const { tags, prefix, command, params } = parseIRC(raw);
    const time = tags.time || new Date().toISOString();
    // Thin wrapper so every system message in this handler carries the
    // IRC message's own timestamp (important during BNC ring buffer replay).
    const sys = (chan, text, sub) => addSys(netId, chan, text, sub, time);
    const from = nickOf(prefix);
    const me   = myNickRef.current[netId] || "";
    const nets = networksRef.current;
    const chans = channelsRef.current;

    switch (command) {
      case "METADATA":
      case "761": {
        const m = parseMetadataLine(raw);
        if (m) setExternalAvatar(netId, m.nick, m.url);
        // Shown only when the person just asked (see metadataCmd.js).
        const at = metadataWindow(netId);
        const text = at && formatMetadataReply(command, params);
        if (text) sys(at, text);
        break;
      }
      case "FAIL": {
        // Standard replies: only a refused metadata command is of interest here.
        if ((params[0] || "").toUpperCase() !== "METADATA") break;
        const at = metadataWindow(netId);
        const text = at && formatMetadataReply("FAIL", params);
        if (text) sys(at, text);
        break;
      }
      case "001": {
        API.getNetworkAvatars(netId).then(map => setNetworkAvatars(netId, map));
        dispatch({ type:"SET_NICK",   netId, nick:params[0] });
        dispatch({ type:"NET_STATUS", id:netId, status:"connected" });
        dispatch({ type:"REPLAY_START", netId }); // suppress unread during BNC ring buffer replay
        ensureChan(netId, STATUS_CHAN);
        // History loaded by replay-done after ring buffer replay completes
        // Re-subscribe MONITOR for any DM channels from a previous session
        {
          const existingDMs = Object.keys(channelsRef.current)
            .filter(k=>k.startsWith(netId+"::"))
            .map(k=>k.split("::")[1])
            .filter(n=>n!==STATUS_CHAN&&!isChanName(n));
          if (existingDMs.length && !monitorUnsupportedRef.current[netId]) {
            const conn=connections.current[netId];
            if (conn?.ready) conn.send(`MONITOR + ${existingDMs.join(",")}`);
          }
        }
        break;
      }

      case "375": // MOTD start — begin buffering
        motdBufRef.current[netId] = [params[params.length-1]||""];
        break;
      case "372": // MOTD line — append to buffer
        (motdBufRef.current[netId] = motdBufRef.current[netId] || [])
          .push(params[params.length-1]||"");
        break;
      case "376": { // End of MOTD — flush buffer as one grouped message
        const lines = motdBufRef.current[netId];
        delete motdBufRef.current[netId];
        if (lines?.length) {
          ensureChan(netId, STATUS_CHAN);
          sys(STATUS_CHAN, lines.join("\n"));
        }
        break;
      }

      case "432": case "433":
        ensureChan(netId, STATUS_CHAN);
        sys(STATUS_CHAN, `⚠ ${params[params.length-1]}: ${params[1]||""}`);
        break;

      case "NICK": {
        // Skip NICK lines that arrived inside a CHATHISTORY batch — they are
        // historical events, not live changes.
        if (tags.batch) {
          const b = batchBufRef.current[netId+"::"+tags.batch];
          if (b?.type === "chathistory" || b?.type === "draft/chathistory") break;
        }
        const newNick = params[0];
        if (from===me) dispatch({ type:"SET_NICK", netId, nick:newNick });
        Object.keys(chans).filter(k=>k.startsWith(netId+"::")).forEach(k=>{
          const chan=k.split("::")[1], ch=chans[k];
          if (ch?.members && from in ch.members) {
            const pfx=ch.members[from];
            dispatch({ type:"DEL_MEMBER", netId, chan, nick:from });
            dispatch({ type:"SET_MEMBERS", netId, chan, members:{[newNick]:pfx} });
            sys(chan, `${from} is now known as ${newNick}`);
          }
        });
        break;
      }

      case "JOIN": {
        // Skip JOIN lines that arrived inside a CHATHISTORY batch — they are
        // historical events; processing them as live would corrupt member list.
        if (tags.batch) {
          const b = batchBufRef.current[netId+"::"+tags.batch];
          if (b?.type === "chathistory" || b?.type === "draft/chathistory") break;
        }
        const chan=(params[0]||"").replace(/^:/,"");
        if (!chan) break;
        dispatch({ type:"CHAN_JOIN", netId, chan });
        if (from===me) {
          const netDefault = defaultChansRef.current[netId];
          if (!netDefault || chan === netDefault) {
            dispatch({ type:"SET_ACTIVE_CHAN", netId, chan });
          }
          // After the initial BNC replay, load history automatically on each
          // new JOIN so the user doesn't need to refresh.  We skip this during
          // replay because the batch loader in replay-done handles it.
          if (replayDoneRef.current[netId]) {
            setTimeout(() => loadChannelHistory(netId, chan), 350);
          }
        } else {
          dispatch({ type:"SET_MEMBERS", netId, chan, members:{[from]:""} });
          sys(chan, `→ ${from} joined`, "membership");
        }
        break;
      }

      case "PART": {
        // Skip PART lines that arrived inside a CHATHISTORY batch.
        if (tags.batch) {
          const b = batchBufRef.current[netId+"::"+tags.batch];
          if (b?.type === "chathistory" || b?.type === "draft/chathistory") break;
        }
        const chan=params[0]; if (!chan) break;
        if (from===me) dispatch({ type:"CHAN_PART", netId, chan });
        else { dispatch({ type:"DEL_MEMBER", netId, chan, nick:from }); sys(chan, `← ${from} left${params[1]?": "+params[1]:""}`, "membership"); }
        break;
      }

      case "KICK": {
        // Skip KICK lines that arrived inside a CHATHISTORY batch.
        if (tags.batch) {
          const b = batchBufRef.current[netId+"::"+tags.batch];
          if (b?.type === "chathistory" || b?.type === "draft/chathistory") break;
        }
        const [chan,target,,reason=""] = params;
        dispatch({ type:"DEL_MEMBER", netId, chan, nick:target });
        sys(chan, `✕ ${target} was kicked by ${from}${reason?": "+reason:""}`, "membership");
        if (target===me) dispatch({ type:"CHAN_PART", netId, chan });
        break;
      }

      case "QUIT": {
        // Skip QUIT lines that arrived inside a CHATHISTORY batch.
        if (tags.batch) {
          const b = batchBufRef.current[netId+"::"+tags.batch];
          if (b?.type === "chathistory" || b?.type === "draft/chathistory") break;
        }
        const reason=params[0]||"";
        Object.keys(chans).filter(k=>k.startsWith(netId+"::")).forEach(k=>{
          const chan=k.split("::")[1];
          if (chans[k]?.members && from in chans[k].members) {
            dispatch({ type:"DEL_MEMBER", netId, chan, nick:from });
            sys(chan, `✕ ${from} quit${reason?": "+reason:""}`, "membership");
          }
        });
        break;
      }

      case "353": {
        // Accumulate NAMES reply batches — 366 (end of names) fires the replace
        const chan=params[2]; if (!chan) break;
        const key=netId+"::"+chan;
        if (!namesBufRef.current[key]) namesBufRef.current[key]={};
        (params[3]||"").trim().split(" ").forEach(e=>{
          if (!e) return;
          // multi-prefix: server may send multiple prefix chars e.g. "~@nick"
          // take the first (highest-ranked) prefix
          let pfxChars="", rest=e;
          while (rest.length && "~&@%+".includes(rest[0])) { pfxChars+=rest[0]; rest=rest.slice(1); }
          const pfx=pfxChars[0]||""; // highest prefix only
          const nick=rest;
          if (nick) namesBufRef.current[key][nick]=pfx;
        });
        break;
      }
      case "366": {
        // End of NAMES — atomically replace member list, clearing any stale entries
        const chan=params[1]; if (!chan) break;
        const key=netId+"::"+chan;
        const members=namesBufRef.current[key]||{};
        delete namesBufRef.current[key];
        dispatch({ type:"REPLACE_MEMBERS", netId, chan, members });
        break;
      }

      case "332": { const chan=params[1]; if (chan) dispatch({ type:"SET_TOPIC", netId, chan, topic:params[2]||"" }); break; }
      case "331": { const chan=params[1]; if (chan) dispatch({ type:"SET_TOPIC", netId, chan, topic:"" }); break; }
      case "TOPIC": {
        // Skip TOPIC lines that arrived inside a CHATHISTORY batch.
        if (tags.batch) {
          const b = batchBufRef.current[netId+"::"+tags.batch];
          if (b?.type === "chathistory" || b?.type === "draft/chathistory") break;
        }
        dispatch({ type:"SET_TOPIC", netId, chan:params[0], topic:params[1]||"" });
        sys(params[0], `${from} set topic: ${params[1]||""}`);
        break;
      }

      case "PRIVMSG":
      case "NOTICE": {
        const target=params[0], text=params[1]||"";
        // BNC control messages from the backend
        if (prefix==="*bnc*"||from==="*bnc*"||prefix==="*korechat*"||from==="*korechat*") {
          // status:<value> — update network connection status in the UI
          if (text.startsWith("status:")) {
            const status=text.slice(7);
            dispatch({ type:"NET_STATUS", id:netId, status });
            // The BNC always replays the ring buffer immediately after sending the
            // initial status message, regardless of whether the status is "connected"
            // or "connecting". Dispatch REPLAY_START on any status so unread counts
            // are suppressed during the ring buffer replay in all cases.
            // REPLAY_DONE fires later on "replay-done" (sent by Subscribe when IRC
            // is already up, or fanOut'd by the 001 handler when IRC connects).
            dispatch({ type:"REPLAY_START", netId });
            break;
          }
          // reminder:{...}: a reminder set on a saved message has come due
          if (text.startsWith("reminder:")) {
            const r=parseReminder(text);
            if (r) {
              const where=r.target||STATUS_CHAN;
              ensureChan(netId, where);
              sys(where, `⏰ Reminder: ${r.nick?r.nick+": ":""}${r.text}`);
              if (getNotifPermission()==="granted") {
                try { const n=new Notification("Reminder",{ body:`${r.nick?r.nick+": ":""}${(r.text||"").slice(0,120)}`, icon:"/icons/icon-192.png", tag:`kc-reminder-${r.id}` }); n.onclick=()=>{ window.focus(); n.close(); }; } catch(e) { /* the browser refused the notification */ }
              }
              loadSaved();
            }
            break;
          }
          // caps:<cap cap ...>: what the server granted, so only what works is offered
          if (text.startsWith("caps:")) {
            dispatch({ type:"SET_CAPS", netId, caps:text.slice(5).split(" ").filter(Boolean) });
            break;
          }
          // offered:<cap cap=value ...>: everything the server offered, for /caps
          if (text.startsWith("offered:")) {
            dispatch({ type:"SET_OFFERED", netId, offered:text.slice(8).split(" ").filter(Boolean) });
            break;
          }
          // isupport:<KEY=value ...>: the network 005 values the BNC exposes
          if (text.startsWith("isupport:")) {
            const values={};
            text.slice(9).split(" ").forEach(kv=>{
              const i=kv.indexOf("=");
              if (i>0) values[kv.slice(0,i)]=kv.slice(i+1);
            });
            dispatch({ type:"SET_ISUPPORT", netId, values });
            break;
          }
          // replay-done nick:<nick> — BNC ring buffer replay complete, update our nick.
          // Now silently load full history for all open windows from our own logs.
          if (text.startsWith("replay-done")) {
            const nickMatch=text.match(/nick:(\S+)/);
            if (nickMatch) dispatch({ type:"SET_NICK", netId, nick:nickMatch[1] });
            // BNC only sends replay-done when it is genuinely connected to IRC,
            // so treat it as an authoritative "connected" signal. This is the
            // belt-and-suspenders companion to the server-side Subscribe fix:
            // even if a stale "status:connecting" arrived after the fanOut
            // "status:connected" due to a race, replay-done always wins.
            dispatch({ type:"NET_STATUS", id:netId, status:"connected" });
            dispatch({ type:"REPLAY_DONE", netId }); // re-enable unread counting
            ensureChan(netId, STATUS_CHAN);

            // Sort all channel message arrays — the BNC ring buffer replays messages
            // in storage order which can be out of chronological sequence when
            // messages from multiple sessions are interleaved in the buffer.
            dispatch({ type:"SORT_MSGS", netId });

            // Load DB history for all open channels.
            // openKeys is captured inside the setTimeout so that channelsRef
            // reflects the JOIN dispatches from this replay batch — those
            // dispatches are async (React state), so the ref hasn't updated yet
            // at the moment replay-done fires.
            // Load DB history for the server window first (no timing dependency).
            loadServerHistory(netId);

            // Load DB history for all open channels.
            // openKeys is captured inside the setTimeout so that channelsRef
            // reflects the JOIN/ensureChan dispatches from the replay batch —
            // those are async (React state), so the ref may not be updated yet
            // at the moment replay-done fires. 500ms is generous but safe.
            const chanPrefix = netId + "::";
            setTimeout(() => {
              replayDoneRef.current[netId] = true;
              const openKeys = Object.keys(channelsRef.current).filter(k =>
                k.startsWith(chanPrefix) && !k.endsWith("::" + STATUS_CHAN)
              );
              // Stagger the NAMES requests instead of firing them all in the same
              // tick. Servers with strict command-flood protection (e.g. UnrealIRCd's
              // default anti-flood class) can silently drop or badly delay some
              // requests in a synchronous burst, which was leaving quiet channels
              // stuck showing "0 users" forever since this is their only source of
              // membership data.
              let namesDelay = 0;
              openKeys.forEach(k => {
                const chan = k.slice(chanPrefix.length);
                loadChannelHistory(netId, chan);
                // Refresh the member list for every channel. The ring buffer 353
                // may reflect a stale snapshot (e.g. before ChanServ restored
                // modes), and the corrective MODE lines are suppressed during
                // replay. Sending NAMES now gets the authoritative current list.
                if (isChanName(chan)) {
                  setTimeout(() => {
                    if (connections.current[netId]?.ready) connections.current[netId].send(`NAMES ${chan}`);
                  }, namesDelay);
                  namesDelay += 250;
                }
              });
              // During BNC replay the nick is unknown until replay-done arrives, so
              // the JOIN handler's from===me guard never fires and SET_ACTIVE_CHAN is
              // never dispatched for the default channel.  Enforce it here once the
              // replay is fully settled.
              const defaultChan = defaultChansRef.current[netId];
              if (defaultChan && openKeys.includes(chanPrefix + defaultChan)) {
                dispatch({ type: "SET_ACTIVE_CHAN", netId, chan: defaultChan });
              }
            }, 500);
            break;
          }
          // channels:<#chan1> [<#chan2> ...] — pre-announce all joined channels so
          // they appear immediately on subscribe, before any replay messages arrive.
          // Without this, quiet channels (no ring-buffer messages) are invisible.
          if (text.startsWith("channels:")) {
            text.slice(9).trim().split(/\s+/).filter(Boolean).forEach(chan => ensureChan(netId, chan));
            break;
          }
          // Reconnect notices: suppress "Reconnecting in 5s… (attempt 1)" to avoid
          // alarming the user on brief hiccups. Show from attempt 2 onwards.
          if (text.startsWith("Reconnecting in ")) {
            const attemptMatch = text.match(/attempt (\d+)/);
            const attempt = attemptMatch ? parseInt(attemptMatch[1]) : 1;
            if (attempt > 1) {
              ensureChan(netId, STATUS_CHAN);
              sys(STATUS_CHAN, `⚠ ${text}`);
            }
            break;
          }
          // All other BNC/korechat notices → show in status channel
          ensureChan(netId, STATUS_CHAN); sys(STATUS_CHAN, text); break;
        }
        const isAction=text.startsWith("\x01ACTION ")&&text.endsWith("\x01");
        const displayText=isAction?`* ${from} ${text.slice(8,-1)}`:text;
        const isDM=target&&!isChanName(target);
        // If the sender has no ! it's a server hostname, not a user — fold into status channel
        const isServer=!prefix.includes("!");
        // For DMs, use `target` when we're the sender (echo-message reflection),
        // otherwise use `from` (incoming DM from someone else).
        const chan=isServer?STATUS_CHAN:isDM?(from===me?target:from):target;

        if (!chan) break;
        clearTyping(netId, chan, from); // a message ends "is typing"
        // An edit replaces a message already shown; it is not a new one.
        if (tags["+draft/edit"]) {
          dispatch({ type:"MODIFY_MSG", netId, chan, msgid:tags["+draft/edit"], nick:from, text:displayText });
          break;
        }
        const msgObj={ type:"message", nick:from, text:displayText, time, id:tags.msgid||Math.random().toString(36), msgid:realMsgId(tags.msgid), replyTo:tags["+draft/reply"]||"" };
        // If this message carries a batch tag, route it into the batch accumulator
        if (tags.batch) {
          const bkey=netId+"::"+tags.batch;
          if (batchBufRef.current[bkey]) {
            batchBufRef.current[bkey].msgs.push({chan, msg:msgObj});
            break; // held until BATCH end
          }
        }
        ensureChan(netId, chan);
        const mention = !isDM && !isServer && from!==me && mentionsNick(displayText, me);
        dispatch({ type:"ADD_MSG", netId, chan, msg:msgObj, mention });
        // History for DMs is loaded when the user navigates to the window (goTo)
        // or opens it via /msg. Loading here would race with incoming messages.

        // ── Browser notifications ──────────────────────────────────────────────
        if (getNotifPermission() === "granted") {
          const myNick = myNickRef.current[netId] || "";
          const isDMwin = !isChanName(chan);
          const isMention = !!myNick && !!msgObj.nick && msgObj.nick !== myNick && mentionsNick(msgObj.text || "", myNick);
          if (msgObj.nick && shouldNotify({
            prefs: notifPrefsRef.current, key: `${netId}::${chan}`, isDM: isDMwin, isMention, text: msgObj.text || "",
            muted: isMutedRef.current(netId, chan), tabVisible: !document.hidden,
          })) {
            const title = isDMwin ? `${msgObj.nick}` : `${msgObj.nick} in ${chan}`;
            const body = msgObj.text?.slice(0, 120) || "";
            try {
              if (typeof Notification !== "undefined") {
                const n = new Notification(title, { body, icon: "/icons/icon-192.png", tag: `kc-${netId}-${chan}` });
                n.onclick = () => { window.focus(); n.close(); };
              }
            } catch(e) { /* the browser refused the notification */ }
          }
        }
        break;
      }

      case "REDACT": {
        // REDACT <target> <msgid> [reason]: the server allowed this deletion.
        const target=params[0], id=params[1];
        if (!target||!id) break;
        const chan=isChanName(target)?target:(from===me?target:from);
        dispatch({ type:"MODIFY_MSG", netId, chan, msgid:id, redact:true });
        break;
      }

      case "TAGMSG": {
        // Tag-only messages: reactions now, typing indicators later.
        if (tags["+typing"]) {
          const t=params[0]||"";
          if (from&&from!==me) setTyping(netId, isChanName(t)?t:from, from, tags["+typing"]);
          break;
        }
        applyReactionTags(netId, from, tags);
        break;
      }

      case "BATCH": {
        const ref=params[0]||"";
        if (ref.startsWith("+")) {
          // BATCH start: +<id> <type> [<chan>]
          const id=ref.slice(1);
          const btype=params[1]||"";
          const bchan=params[2]||"";
          batchBufRef.current[netId+"::"+id]={ type:btype, chan:bchan, msgs:[] };
        } else if (ref.startsWith("-")) {
          // BATCH end: flush accumulated messages
          const id=ref.slice(1);
          const bkey=netId+"::"+id;
          const batch=batchBufRef.current[bkey];
          delete batchBufRef.current[bkey];
          if (!batch) break;
          const isChatHistory=batch.type==="chathistory"||batch.type==="draft/chathistory";
          if (isChatHistory && batch.msgs.length > 0) {
            // Group by channel and prepend as history
            const byChan={};
            batch.msgs.forEach(({chan,msg})=>{
              if (!byChan[chan]) byChan[chan]=[];
              byChan[chan].push(msg);
            });
            Object.entries(byChan).forEach(([chan,msgs])=>{
              ensureChan(netId, chan);
              dispatch({ type:"PREPEND_MSGS", netId, chan, msgs });
              // Silent — no announcement for server history
            });
          } else {
            // Non-history batch — dispatch messages normally
            batch.msgs.forEach(({chan,msg})=>{
              ensureChan(netId, chan);
              dispatch({ type:"ADD_MSG", netId, chan, msg });
            });
          }
        }
        break;
      }

      // WHOIS — buffer all response lines and flush as a single grouped message
      // on 318 (End of WHOIS) so the result appears under one timestamp.
      // 307/313/320/671 are also WHOIS fields; handle them here so they don't
      // leak to STATUS_CHAN via the numeric fallback.
      case "311": { // RPL_WHOISUSER — start buffer
        whoisBufRef.current[netId] = {
          nick: params[1],
          info: { nick: params[1], user: params[2], host: params[3], realname: params[5]||"", channels: [], server: "", serverInfo: "", account: "", oper: false, secure: false, idle: null, signon: null, away: "" },
          lines: [`⦿ ${params[1]}  (${params[2]}@${params[3]})  —  ${params[5]||""}`]
        };
        break;
      }
      case "319": { const w=whoisBufRef.current[netId]; if(w) { w.lines.push(`  Channels: ${params[2]||""}`); w.info.channels.push(...parseWhoisChannels(params[2])); } break; }
      case "312": { const w=whoisBufRef.current[netId]; if(w) { w.lines.push(`  Server: ${params[2]}  (${params[3]||""})`); w.info.server=params[2]||""; w.info.serverInfo=params[3]||""; } break; }
      case "330": { const w=whoisBufRef.current[netId]; if(w) { w.lines.push(`  Account: ${params[2]}`); w.info.account=params[2]||""; } break; }
      case "313": { const w=whoisBufRef.current[netId]; if(w) { w.lines.push(`  IRC Operator`); w.info.oper=true; } break; }
      case "320": { const w=whoisBufRef.current[netId]; if(w) w.lines.push(`  ${params[params.length-1]||"Network Administrator"}`); break; }
      case "671": { const w=whoisBufRef.current[netId]; if(w) { w.lines.push(`  Secure connection`); w.info.secure=true; } break; }
      case "301": { // RPL_AWAY: part of a WHOIS reply, otherwise shown as before
        const w=whoisBufRef.current[netId];
        if (w && w.nick.toLowerCase()===(params[1]||"").toLowerCase()) { w.info.away=params[2]||"away"; w.lines.push(`  Away: ${params[2]||""}`); }
        else if (params[params.length-1]) { ensureChan(netId,STATUS_CHAN); sys(STATUS_CHAN, params[params.length-1]); }
        break;
      }
      case "307": break; // Registered nick — redundant with Account field, suppress
      case "317": { // RPL_WHOISIDLE
        const w=whoisBufRef.current[netId];
        if(w) { w.info.idle=parseInt(params[2]||0); w.info.signon=parseInt(params[3]||0)||null; const idle=parseInt(params[2]||0); const h=Math.floor(idle/3600),m=Math.floor((idle%3600)/60),s=idle%60; w.lines.push(`  Idle: ${h?h+"h ":""}${m?m+"m ":""}${s}s`); }
        break;
      }
      case "318": { // RPL_ENDOFWHOIS — flush buffer
        const w=whoisBufRef.current[netId];
        delete whoisBufRef.current[netId];
        // A profile card asked for this one: hand it over instead of printing.
        const asked=w?.nick||params[1]||"";
        if (wantsProfile(netId,asked)) { if (w) resolveProfile(netId,asked,w.info); else failProfile(netId,asked); break; }
        if(w?.lines?.length) {
          w.lines.push(`  ─── end of whois ───`);
          ensureChan(netId, w.nick);
          sys(w.nick, w.lines.join("\n"));
        }
        break;
      }
      case "321": break;
      case "322": ensureChan(netId,STATUS_CHAN); sys(STATUS_CHAN,`  ${params[1]}  (${params[2]} users)  ${params[3]||""}`); break;
      case "323": sys(STATUS_CHAN,"End of /LIST"); break;
      case "MODE": {
        // Skip MODE lines that arrived inside a CHATHISTORY batch — historical
        // mode changes should not mutate the current member prefix state.
        if (tags.batch) {
          const b = batchBufRef.current[netId+"::"+tags.batch];
          if (b?.type === "chathistory" || b?.type === "draft/chathistory") break;
        }
        const target=params[0], modeStr=params.slice(1).join(" ");
        if (isChanName(target)) {
          sys(target,`${from} sets mode ${modeStr}`,"membership");
          // Update member prefixes for mode changes that affect them
          const modeChars=params[1]||"";
          const modeToPrefix={"o":"@","h":"%","v":"+","a":"&","q":"~"};
          let argIdx=2; let dir="+"; let memberModeChanged=false;
          for (const ch of modeChars) {
            if (ch==="+"||ch==="-") { dir=ch; continue; }
            if (modeToPrefix[ch]) {
              const nick=params[argIdx++];
              if (nick) {
                dispatch({ type:"SET_MEMBER_PREFIX", netId, chan:target, nick, prefix:dir==="+"?modeToPrefix[ch]:"" });
                memberModeChanged=true;
              }
            } else if ("beIklLjf".includes(ch)) {
              argIdx++; // these modes consume an argument but aren't member modes
            }
          }
          // After any member mode change, request fresh NAMES to get authoritative
          // prefix state (handles multi-prefix and mode removal correctly)
          if (memberModeChanged) {
            const conn=connections.current[netId];
            if (conn?.ready) conn.send(`NAMES ${target}`);
          }
        }
        break;
      }
      case "324": sys(params[1]||STATUS_CHAN,`Mode for ${params[1]}: ${params[2]||""}`); break;
      case "INVITE": ensureChan(netId,STATUS_CHAN); sys(STATUS_CHAN,`${from} invited you to ${params[1]}`); break;
      case "305": case "306": // /away set (306) or cleared (305); the page may show what was missed
        ensureChan(netId,STATUS_CHAN); sys(STATUS_CHAN,params[params.length-1]);
        window.dispatchEvent(new CustomEvent("kc-away",{detail:{on:command==="306"}}));
        break;
      case "381": ensureChan(netId,STATUS_CHAN); sys(STATUS_CHAN,`★ ${params[params.length-1]}`); break;
      case "491": case "464": ensureChan(netId,STATUS_CHAN); sys(STATUS_CHAN,`⚠ OPER failed: ${params[params.length-1]}`); break;
      case "303": { // RPL_ISON: answer to a check made when a conversation was opened
        const r=resolveNickCheck(isonRef.current,netId,params[params.length-1]);
        if (r) {
          dispatch({type:"SET_PRESENCE",netId,nick:r.nick,status:r.online?"online":"offline"});
          if (!r.online) { ensureChan(netId,r.nick); sys(r.nick,offlineNotice(r.nick)); }
        }
        break;
      }
      case "401": { // ERR_NOSUCHNICK: say so in the conversation it refers to
        const target=params[1]||"";
        if (!target) break;
        if (wantsProfile(netId,target)) { failProfile(netId,target); break; }
        if (isChanName(target)) { ensureChan(netId,target); sys(target,`No such channel: ${target}`); break; }
        ensureChan(netId,target);
        dispatch({type:"SET_PRESENCE",netId,nick:target,status:"offline"});
        sys(target,noSuchNickNotice(target));
        break;
      }
      case "730": { // RPL_MONONLINE — nicks are now online
        const nicks=(params[1]||"").split(",").map(n=>n.split("!")[0]).filter(Boolean);
        nicks.forEach(nick=>dispatch({type:"SET_PRESENCE",netId,nick,status:"online"}));
        break;
      }
      case "731": { // RPL_MONOFFLINE — nicks are offline
        const nicks=(params[1]||"").split(",").map(n=>n.split("!")[0]).filter(Boolean);
        nicks.forEach(nick=>dispatch({type:"SET_PRESENCE",netId,nick,status:"offline"}));
        break;
      }
      case "732": case "733": break; // MONITOR list / list-full — ignore
      case "421": {
        // Unknown command — suppress 421 for MONITOR (server doesn't support it)
        // and disable MONITOR for this network so we stop sending it.
        const unknownCmd = params.length > 2 ? params[params.length - 2].toUpperCase() : "";
        if (unknownCmd === "MONITOR") {
          monitorUnsupportedRef.current[netId] = true;
          break;
        }
        // All other 421s — show in status channel
        const text421 = params[params.length - 1] || "";
        if (text421 && text421 !== me) { ensureChan(netId, STATUS_CHAN); sys(STATUS_CHAN, numericText(params, me, "421")); }
        break;
      }
      case "ERROR":
        dispatch({ type:"NET_STATUS", id:netId, status:"error", msg:params[0]||"" });
        ensureChan(netId,STATUS_CHAN); sys(STATUS_CHAN,`ERROR: ${params[0]||""}`);
        break;

      default:
        if (isMetadataNumeric(command) && metadataWindow(netId)) {
          const at = metadataWindow(netId);
          const text = formatMetadataReply(command, params);
          if (text) sys(at, text);
          if (command === "762") metadataDone(netId);
          break;
        }
        if (/^\d+$/.test(command)) {
          const text=params[params.length-1]||"";
          // Suppress uninteresting numerics; show everything else as plain text
          // (no [NNN] prefix — the number is IRC protocol noise, not useful to users).
          if (!["333","005","004","002","003","001","730","731","732","733"].includes(command)&&text&&text!==me) {
            ensureChan(netId,STATUS_CHAN); sys(STATUS_CHAN, numericText(params, me, command));
          }
        }
        break;
    }
}
