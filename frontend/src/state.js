// Most messages kept in memory per window. Scrolling up loads older pages
// until this is reached.
export const MAX_MSGS = 5000;

export const CHAN_KEY    = (netId, chan) => `${netId}::${chan}`;
export const STATUS_CHAN = "__status__";

// True when name looks like a channel rather than a nick. Accepts every
// channel prefix of RFC 2811; none of them can start a nick. The network's
// exact CHANTYPES is available in state.isupport[netId].CHANTYPES.
export const isChanName = n => !!n && "#&!+".includes(n[0]);

// A real server msgid, as opposed to the synthetic "log-<row id>" the BNC
// assigns to logged rows that never had one. Returns "" when there is none.
export const realMsgId = id => (id && !/^log-\d+$/.test(id) ? id : "");

// Content fingerprint used only as a fallback when a message has no server
// msgid to compare. Second precision, so two identical lines a minute apart
// are no longer collapsed.
export const msgFp = m =>
  `${m.nick}|${m.time ? new Date(m.time).toISOString().slice(0,19) : ""}|${(m.text||"").slice(0,40)}`;

// Two messages that both carry a real msgid are distinct unless the ids match
// (handled by seenMsgIds), so the fingerprint may only merge when at least one
// side lacks one: echo-message reflections, synthetic self-echoes and servers
// without message-tags.
// seenMsgIds only needs to remember ids still on screen. Once it has grown
// well past what the retained messages can account for, rebuild it from them.
export const SEEN_PRUNE_THRESHOLD = 20000;
export function pruneSeenMsgIds(messages, seen, count) {
  if (count < SEEN_PRUNE_THRESHOLD) return { seen, count };
  const next = {};
  Object.values(messages).forEach(list => list.forEach(m => { if (m.id) next[m.id] = true; }));
  return { seen: next, count: Object.keys(next).length };
}

export const isFpDuplicate = (a, b) => !(a.msgid && b.msgid) && msgFp(a) === msgFp(b);

// ─── Reducer ──────────────────────────────────────────────────────────────────
export const INIT = {
  networks:{}, networkOrder:[],
  channels:{}, messages:{}, unread:{}, mentions:{},
  activeNet:null, activeChan:{}, myNick:{},
  seenMsgIds:{}, // msgid→true for dedup of server history replay
  seenCount:0,   // approximate size of seenMsgIds, drives pruning
  caps:{},       // { [netId]: ["message-tags", "draft/message-redaction", ...] } the server granted
  offered:{},    // { [netId]: ["message-tags", "sasl=PLAIN", ...] } everything the server offered
  isupport:{},   // { [netId]: { CHANTYPES, CASEMAPPING, PREFIX, NETWORK, ... } } from the BNC
  replaying:new Set(), // netIds currently in BNC ring buffer replay — suppress unread
  presence:{}, // { [netId]: { [nick]: "online"|"offline" } }
  // Windows showing an older part of the history (after jumping to a search
  // result). Live messages are not appended there; they are counted in
  // `behind` and appear when the window returns to the latest.
  detached:{}, behind:{},
};

export function reducer(s, a) {
  switch (a.type) {
    case "NET_ADD":
      return { ...s,
        networks: { ...s.networks, [a.net.id]: { ...a.net, status: a.net.status||"disconnected" } },
        networkOrder: s.networkOrder.includes(a.net.id) ? s.networkOrder : [...s.networkOrder, a.net.id],
      };
    case "NET_UPDATE":
      if (!s.networks[a.net.id]) return s;
      return { ...s, networks: { ...s.networks, [a.net.id]: { ...s.networks[a.net.id], ...a.net } } };
    case "NET_REMOVE": {
      const nets2={...s.networks}; delete nets2[a.id];
      const order2=s.networkOrder.filter(x=>x!==a.id);
      const chans2=Object.fromEntries(Object.entries(s.channels).filter(([k])=>!k.startsWith(a.id+"::")));
      const msgs2=Object.fromEntries(Object.entries(s.messages).filter(([k])=>!k.startsWith(a.id+"::")));
      const unr2=Object.fromEntries(Object.entries(s.unread).filter(([k])=>!k.startsWith(a.id+"::")));
      const ac2={...s.activeChan}; delete ac2[a.id];
      const pres2={...s.presence}; delete pres2[a.id];
      return { ...s, networks:nets2, networkOrder:order2, channels:chans2, messages:msgs2, unread:unr2, activeChan:ac2,
        presence:pres2, activeNet: s.activeNet===a.id?(order2[0]||null):s.activeNet };
    }
    case "NET_STATUS": {
      if (!s.networks[a.id]) return s;
      return { ...s, networks: { ...s.networks, [a.id]: { ...s.networks[a.id], status:a.status, status_msg:a.msg||"" } } };
    }
    case "NET_DEL": {
      const nets={...s.networks}; delete nets[a.id];
      const order=s.networkOrder.filter(x=>x!==a.id);
      const channels=Object.fromEntries(Object.entries(s.channels).filter(([k])=>!k.startsWith(a.id+"::")));
      const messages=Object.fromEntries(Object.entries(s.messages).filter(([k])=>!k.startsWith(a.id+"::")));
      const unread  =Object.fromEntries(Object.entries(s.unread  ).filter(([k])=>!k.startsWith(a.id+"::")));
      const activeChan={...s.activeChan}; delete activeChan[a.id];
      const presence={...s.presence}; delete presence[a.id];
      return { ...s, networks:nets, networkOrder:order, channels, messages, unread, activeChan, presence,
        activeNet: s.activeNet===a.id?(order[0]||null):s.activeNet };
    }
    case "NET_REORDER":     return { ...s, networkOrder: a.order };
    case "SET_NICK":        return { ...s, myNick:{...s.myNick,[a.netId]:a.nick} };
    case "SET_ACTIVE_NET":  return { ...s, activeNet:a.id };
    case "SET_ACTIVE_CHAN": return { ...s, activeChan:{...s.activeChan,[a.netId]:a.chan} };
    case "CHAN_JOIN": {
      const k=CHAN_KEY(a.netId,a.chan);
      const existing = s.channels[k] || {topic:"",members:{}};
      return { ...s,
        channels:   {...s.channels,  [k]: {...existing, left:false}},
        messages:   {...s.messages,  [k]: s.messages[k]  || []},
        unread:     {...s.unread,    [k]: s.unread[k]    || 0},
        activeChan: s.activeChan[a.netId] ? s.activeChan : {...s.activeChan,[a.netId]:a.chan},
        activeNet:  s.activeNet || a.netId,
      };
    }
    case "CHAN_PART": {
      const k=CHAN_KEY(a.netId,a.chan);
      // Keep the channel in state (preserving history) but mark it as left.
      // CHAN_PART_REMOVE (used when user explicitly closes it) actually removes it.
      const channels={...s.channels, [k]:{...s.channels[k], left:true, members:{}}};
      const unread  ={...s.unread, [k]:0};
      const mentions={...s.mentions, [k]:0};
      const rem=Object.keys(s.channels).filter(x=>x.startsWith(a.netId+"::") && x!==k);
      const newChan=rem.length ? rem[rem.length-1].split("::")[1] : STATUS_CHAN;
      return { ...s, channels, unread, mentions, activeChan:{...s.activeChan,[a.netId]:newChan} };
    }
    case "CHAN_REJOIN": {
      const k=CHAN_KEY(a.netId,a.chan);
      if (!s.channels[k]) return s;
      return { ...s, channels:{...s.channels,[k]:{...s.channels[k],left:false,members:{}}} };
    }
    case "CHAN_PART_REMOVE": {
      const k=CHAN_KEY(a.netId,a.chan);
      const channels={...s.channels}; delete channels[k];
      const messages={...s.messages}; delete messages[k];
      const unread  ={...s.unread};   delete unread[k];
      const rem=Object.keys(channels).filter(x=>x.startsWith(a.netId+"::"));
      const newChan=rem.length ? rem[rem.length-1].split("::")[1] : null;
      return { ...s, channels, messages, unread, activeChan:{...s.activeChan,[a.netId]:newChan} };
    }
    case "SET_TOPIC": {
      const k=CHAN_KEY(a.netId,a.chan);
      if (!s.channels[k]) return s;
      return { ...s, channels:{...s.channels,[k]:{...s.channels[k],topic:a.topic}} };
    }
    case "SET_MEMBERS": {
      const k=CHAN_KEY(a.netId,a.chan);
      return { ...s, channels:{...s.channels,[k]:{...(s.channels[k]||{topic:""}),
        members:{...(s.channels[k]?.members||{}),...a.members}}} };
    }
    case "REPLACE_MEMBERS": {
      // Atomically replace the full member list (called on 366 end-of-names)
      const k=CHAN_KEY(a.netId,a.chan);
      return { ...s, channels:{...s.channels,[k]:{...(s.channels[k]||{topic:""}),
        members:a.members}} };
    }
    case "SET_MEMBER_PREFIX": {
      // Update a single member's prefix (e.g. MODE +o/-o)
      const k=CHAN_KEY(a.netId,a.chan);
      if (!s.channels[k]?.members) return s;
      const members={...s.channels[k].members};
      if (!(a.nick in members)) return s; // nick not in list, ignore
      members[a.nick]=a.prefix;
      return { ...s, channels:{...s.channels,[k]:{...s.channels[k],members}} };
    }
    case "DEL_MEMBER": {
      const k=CHAN_KEY(a.netId,a.chan);
      if (!s.channels[k]) return s;
      const members={...s.channels[k].members}; delete members[a.nick];
      return { ...s, channels:{...s.channels,[k]:{...s.channels[k],members}} };
    }
    case "ADD_MSG": {
      const k=CHAN_KEY(a.netId,a.chan);
      // Deduplicate by msgid — prevents server history replay from re-adding
      // messages already in our ring buffer or already shown this session
      if (a.msg.id && s.seenMsgIds[a.msg.id]) return s;
      // Content fingerprint dedup — catches echo-message reflections and duplicate
      // ring-buffer replays on servers without msgid (e.g. Undernet).
      // During replay check all existing messages; outside replay only last 30
      // (echo-message arrives within ms so a narrow window is fine and fast).
      const existing=s.messages[k]||[];
      if (existing.length) {
        const isReplayingNow=s.replaying.has(a.netId);
        const recent=isReplayingNow?existing:existing.length>30?existing.slice(-30):existing;
        if (recent.some(m=>isFpDuplicate(m,a.msg))) return s;
      }
      // A window showing older history has a gap before the live end, so a live
      // line is only counted. It is in the log and loads on returning to latest.
      if (s.detached[k]) return { ...s, behind:{...s.behind,[k]:(s.behind[k]||0)+1} };
      const msgs=[...existing,a.msg].slice(-MAX_MSGS);
      const isActive=s.activeNet===a.netId&&s.activeChan[a.netId]===a.chan;
      const isReplaying=s.replaying.has(a.netId);
      // During replay, leave unread counts unchanged — replayed messages are
      // historical, not new. On a fresh login/refresh the unread map starts empty
      // (INIT), so "leave unchanged" is equivalent to "zero point". On a mid-session
      // WS reconnect this also correctly preserves the counts the user accumulated
      // before the drop, which isReplaying?0 would have incorrectly wiped.
      const messagesNext={...s.messages,[k]:msgs};
      const pruned=pruneSeenMsgIds(
        messagesNext,
        a.msg.id ? {...s.seenMsgIds, [a.msg.id]:true} : s.seenMsgIds,
        s.seenCount+(a.msg.id?1:0));
      return { ...s,
        messages:   messagesNext,
        seenMsgIds: pruned.seen,
        seenCount:  pruned.count,
        unread:     isReplaying ? s.unread : {...s.unread, [k]:isActive?0:(s.unread[k]||0)+1},
        // Mentions are the subset of unread lines that name the user. The
        // sidebar badges only these (and DMs); other unread is shown in bold.
        mentions:   isReplaying ? s.mentions
                  : isActive    ? {...s.mentions, [k]:0}
                  : a.mention   ? {...s.mentions, [k]:(s.mentions[k]||0)+1}
                  : s.mentions,
      };
    }
    case "REPLACE_MSGS": {
      // Show exactly these messages in a window (a page around a search
      // result, or the latest page again). a.detached marks a window that
      // is not at the live end.
      const k=CHAN_KEY(a.netId,a.chan);
      const msgs=[...a.msgs].sort((x,y)=>new Date(x.time)-new Date(y.time));
      const seen={...s.seenMsgIds};
      msgs.forEach(m=>{ if (m.id) seen[m.id]=true; });
      const messagesNext={...s.messages,[k]:msgs};
      const pruned=pruneSeenMsgIds(messagesNext, seen, s.seenCount+msgs.length);
      return { ...s, messages:messagesNext, seenMsgIds:pruned.seen, seenCount:pruned.count,
        detached:{...s.detached,[k]:!!a.detached}, behind:{...s.behind,[k]:0} };
    }
    case "SET_DETACHED": {
      const k=CHAN_KEY(a.netId,a.chan);
      return { ...s, detached:{...s.detached,[k]:!!a.value}, behind:{...s.behind,[k]:0} };
    }
    case "PREPEND_MSGS": {
      // Insert historical messages before existing ones, deduplicating by id
      // and by content fingerprint (catches BNC replay msgs with random IDs
      // that duplicate log entries).
      const k=CHAN_KEY(a.netId,a.chan);
      const existing=s.messages[k]||[];
      let newSeen={...s.seenMsgIds};
      // Fingerprint index of existing messages for the no-msgid fallback.
      const existingByFp=new Map();
      existing.forEach(m=>{
        const fp=msgFp(m);
        if (!existingByFp.has(fp)) existingByFp.set(fp,[]);
        existingByFp.get(fp).push(m);
      });
      const fresh=a.msgs.filter(m=>{
        if (m.id && newSeen[m.id]) return false;
        if (m.id) newSeen[m.id]=true;
        const fp=msgFp(m);
        const peers=existingByFp.get(fp);
        if (peers && peers.some(x=>isFpDuplicate(x,m))) return false;
        if (peers) peers.push(m); else existingByFp.set(fp,[m]);
        return true;
      });
      if (!fresh.length) return s;
      // Sort combined chronologically; use original index as tiebreaker for same-timestamp msgs
      const combined=[...fresh,...existing]
        .sort((a,b)=>{
          const td=new Date(a.time)-new Date(b.time);
          return td !== 0 ? td : 0;
        })
        .slice(-MAX_MSGS);
      const messagesNext={...s.messages,[k]:combined};
      const pruned=pruneSeenMsgIds(messagesNext, newSeen, s.seenCount+fresh.length);
      return { ...s,
        messages:   messagesNext,
        seenMsgIds: pruned.seen,
        seenCount:  pruned.count,
      };
    }
    case "SET_CAPS": {
      return { ...s, caps:{...s.caps, [a.netId]:a.caps} };
    }
    case "SET_OFFERED": {
      return { ...s, offered:{...s.offered, [a.netId]:a.offered} };
    }
    // An edit or deletion of a message already shown. Only the author may edit.
    case "MODIFY_MSG": {
      const k=CHAN_KEY(a.netId,a.chan);
      const list=s.messages[k];
      const i=list?list.findIndex(m=>m.msgid&&m.msgid===a.msgid):-1;
      if (i<0) return s;
      const cur=list[i];
      if (!a.redact && (a.nick||"").toLowerCase()!==(cur.nick||"").toLowerCase()) return s;
      const next=list.slice();
      next[i]=a.redact?{...cur,text:"",deleted:true}:{...cur,text:a.text,edited:true};
      return { ...s, messages:{...s.messages,[k]:next} };
    }
    case "SET_ISUPPORT": {
      return { ...s, isupport:{...s.isupport, [a.netId]:a.values} };
    }
    case "REPLAY_START": {
      const r=new Set(s.replaying); r.add(a.netId);
      return { ...s, replaying:r };
    }
    case "REPLAY_DONE": {
      const r=new Set(s.replaying); r.delete(a.netId);
      return { ...s, replaying:r };
    }
    case "SORT_MSGS": {
      // Sort all message arrays for a network chronologically after BNC replay.
      const prefix = a.netId + "::";
      const updated = {...s.messages};
      Object.keys(updated).forEach(k => {
        if (k.startsWith(prefix)) {
          updated[k] = [...updated[k]].sort((a,b) => new Date(a.time) - new Date(b.time));
        }
      });
      return { ...s, messages: updated };
    }
    case "SET_UNREAD": {
      // Counts from the bouncer's read markers. They replace the page's own
      // counts for every window except the status window and the one on screen.
      const keep=k=>k.endsWith("::"+STATUS_CHAN) || (s.activeNet && k===CHAN_KEY(s.activeNet,s.activeChan[s.activeNet]));
      const unread={}, mentions={};
      for (const k of Object.keys(s.unread))   if (keep(k)) unread[k]=s.unread[k];
      for (const k of Object.keys(s.mentions)) if (keep(k)) mentions[k]=s.mentions[k];
      for (const [k,n] of Object.entries(a.counts))   if (!keep(k)) unread[k]=n;
      for (const [k,n] of Object.entries(a.mentions)) if (!keep(k)) mentions[k]=n;
      return { ...s, unread, mentions };
    }
    case "CLEAR_ALL_UNREAD": return { ...s, unread:{}, mentions:{} };
    case "CLEAR_UNREAD": {
      const k=CHAN_KEY(a.netId,a.chan);
      return { ...s, unread:{...s.unread,[k]:0}, mentions:{...s.mentions,[k]:0} };
    }
    case "SET_PRESENCE": {
      const netPres={...(s.presence[a.netId]||{})};
      netPres[a.nick]=a.status;
      return { ...s, presence:{...s.presence,[a.netId]:netPres} };
    }
    default: return s;
  }
}
