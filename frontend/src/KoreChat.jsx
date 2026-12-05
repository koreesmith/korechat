import React, { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { CHAN_KEY, INIT, STATUS_CHAN, isChanName, realMsgId, reducer } from "./state.js";
import { getNotifPermission } from "./config.js";
import { nickOf, parseIRC } from "./irc.js";
import { openWS } from "./ws.js";
import { API } from "./api.js";
import { CMDS } from "./commands.js";
import { THEMES, ThemeCtx } from "./theme.jsx";
import { QuickSwitcherModal } from "./components/QuickSwitcher.jsx";
import { UserSettingsModal } from "./components/UserSettingsModal.jsx";
import { Avatar, StatusDot, _avatarCache } from "./components/Avatar.jsx";
import { AddNetworkModal, NetworkSettingsModal } from "./components/NetworkModals.jsx";
import { UserMenuPopup } from "./components/UserMenuPopup.jsx";
import { CtxItem, SectionHeader, SidebarItem } from "./components/SidebarParts.jsx";
import { DaySeparator, MembershipGroup, MsgRow } from "./components/Messages.jsx";
import { InputBar } from "./components/InputBar.jsx";

export function KoreChat({ currentUser: _currentUser, onLogout, onAdmin, appTheme, appToggleTheme, appSetTheme }) {
  const [isMobile, setIsMobile] = useState(()=>window.innerWidth<=768);
  useEffect(()=>{
    const handler = ()=>setIsMobile(window.innerWidth<=768);
    window.addEventListener("resize",handler);
    return ()=>window.removeEventListener("resize",handler);
  },[]);
    const [state, dispatch] = useReducer(reducer, INIT);
  const [me, setMe]        = useState(_currentUser); // local copy updated on profile save
  const [showAddNet,   setShowAddNet]   = useState(false);
  const [netSettings,  setNetSettings]  = useState(null); // network object being edited
  const [showUsers,    setShowUsers]    = useState(true);
  const [showUsersMobile, setShowUsersMobile] = useState(false);
  const [showLeftSidebar, setShowLeftSidebar] = useState(true);
  const [collapsed,    setCollapsed]    = useState(() => {
    try { return JSON.parse(_currentUser?.sidebar_collapsed || '{}'); } catch { return {}; }
  }); // key: netId+"::channels" | netId+"::dms" | netId+"::starred"
  const _collapsedMounted = React.useRef(false);
  React.useEffect(() => {
    if (!_collapsedMounted.current) { _collapsedMounted.current = true; return; }
    const t = setTimeout(() => {
      fetch("/api/v1/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sidebar_collapsed: JSON.stringify(collapsed) }),
        credentials: "include",
      }).catch(() => {});
    }, 800);
    return () => clearTimeout(t);
  }, [collapsed]);
  const [starred, setStarred] = useState(() => {
    try { return JSON.parse(_currentUser?.sidebar_starred || localStorage.getItem("kc_starred") || "{}"); } catch { return {}; }
  }); // { [netId]: string[] }
  const _starredMounted = React.useRef(false);
  React.useEffect(() => {
    if (!_starredMounted.current) { _starredMounted.current = true; return; }
    localStorage.setItem("kc_starred", JSON.stringify(starred));
    const t = setTimeout(() => {
      fetch("/api/v1/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sidebar_starred: JSON.stringify(starred) }),
        credentials: "include",
      }).catch(() => {});
    }, 800);
    return () => clearTimeout(t);
  }, [starred]);
  const toggleStar = (netId, name) => setStarred(prev => {
    const cur = prev[netId] || [];
    const next = cur.includes(name) ? cur.filter(n => n !== name) : [...cur, name];
    return {...prev, [netId]: next};
  });
  const isStarred = (netId, name) => (starred[netId] || []).includes(name);
  const [muted, setMuted] = useState(() => {
    try { return JSON.parse(_currentUser?.sidebar_muted || localStorage.getItem("kc_muted") || "{}"); } catch { return {}; }
  }); // { [netId]: string[] }
  const _mutedMounted = React.useRef(false);
  React.useEffect(() => {
    if (!_mutedMounted.current) { _mutedMounted.current = true; return; }
    localStorage.setItem("kc_muted", JSON.stringify(muted));
    const t = setTimeout(() => {
      fetch("/api/v1/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sidebar_muted: JSON.stringify(muted) }),
        credentials: "include",
      }).catch(() => {});
    }, 800);
    return () => clearTimeout(t);
  }, [muted]);
  const toggleMute = (netId, name) => setMuted(prev => {
    const cur = prev[netId] || [];
    const next = cur.includes(name) ? cur.filter(n => n !== name) : [...cur, name];
    return {...prev, [netId]: next};
  });
  const isMuted = (netId, name) => (muted[netId] || []).includes(name);
  const [defaultChans, setDefaultChans] = useState(() => {
    try { return JSON.parse(_currentUser?.default_channels || "{}"); } catch { return {}; }
  }); // { [netId]: chanName }
  const _defaultChansMounted = React.useRef(false);
  React.useEffect(() => {
    if (!_defaultChansMounted.current) { _defaultChansMounted.current = true; return; }
    const t = setTimeout(() => {
      fetch("/api/v1/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ default_channels: JSON.stringify(defaultChans) }),
        credentials: "include",
      }).catch(() => {});
    }, 800);
    return () => clearTimeout(t);
  }, [defaultChans]);
  const toggleDefault = (netId, chan) => setDefaultChans(prev => {
    const copy = {...prev};
    if (copy[netId] === chan) delete copy[netId];
    else copy[netId] = chan;
    return copy;
  });
  const isDefault = (netId, chan) => defaultChans[netId] === chan;
  // Ref so the WebSocket JOIN handler can read the current default without stale closure issues
  const defaultChansRef = React.useRef(defaultChans);
  React.useEffect(() => { defaultChansRef.current = defaultChans; }, [defaultChans]);
  const [unreadOnly, setUnreadOnly] = useState(() => localStorage.getItem("kc_unread_only")==="1");
  React.useEffect(() => { localStorage.setItem("kc_unread_only", unreadOnly?"1":"0"); }, [unreadOnly]);
  const [compactMode, setCompactMode] = useState(() => localStorage.getItem("kc_compact_mode")==="1");
  React.useEffect(() => { localStorage.setItem("kc_compact_mode", compactMode?"1":"0"); }, [compactMode]);
  const [chanSortMode, setChanSortMode] = useState(() => {
    try { return JSON.parse(localStorage.getItem("kc_chan_sort") || "{}"); } catch { return {}; }
  }); // { [netId]: "alpha" | "recent" | "manual" }
  React.useEffect(() => { localStorage.setItem("kc_chan_sort", JSON.stringify(chanSortMode)); }, [chanSortMode]);
  const [chanManualOrder, setChanManualOrder] = useState(() => {
    try { return JSON.parse(localStorage.getItem("kc_chan_order") || "{}"); } catch { return {}; }
  }); // { [netId]: string[] }
  React.useEffect(() => { localStorage.setItem("kc_chan_order", JSON.stringify(chanManualOrder)); }, [chanManualOrder]);
  const [draggingChan, setDraggingChan] = useState(null); // {netId, name}
  const [dragOverChan, setDragOverChan] = useState(null); // {netId, name}
  const _netOrderReady = React.useRef(false);
  const [draggingNetId, setDraggingNetId] = useState(null);
  const [dragOverNetId, setDragOverNetId] = useState(null);
  const [userMenu,     setUserMenu]     = useState(null); // {nick, pfx, x, y, chan, netId}
  const [ignoredNicks, setIgnoredNicks] = useState(() => {
    try { return new Set(JSON.parse(_currentUser?.sidebar_ignored || "[]")); } catch { return new Set(); }
  }); // client-side ignore list — persisted to user profile
  const _ignoredMounted = React.useRef(false);
  React.useEffect(() => {
    if (!_ignoredMounted.current) { _ignoredMounted.current = true; return; }
    const t = setTimeout(() => {
      fetch("/api/v1/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sidebar_ignored: JSON.stringify([...ignoredNicks]) }),
        credentials: "include",
      }).catch(() => {});
    }, 800);
    return () => clearTimeout(t);
  }, [ignoredNicks]);
  const [showLogs,     setShowLogs]     = useState(false);
  const [settingsInitTab, setSettingsInitTab] = useState("browse");

  const [ctxMenu, setCtxMenu] = useState(null);     // {x,y,net} network right-click
const [chanCtxMenu, setChanCtxMenu] = useState(null); // {x,y,netId,chan,left} channel right-click
const [dmCtxMenu, setDmCtxMenu] = useState(null);     // {x,y,netId,nick} DM right-click
const [msgNickMenu, setMsgNickMenu] = useState(null); // {x,y,netId,nick} nick click in messages
  const [showQuickSwitch, setShowQuickSwitch] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false); // mobile drawer
  const [leftWidth,  setLeftWidth]  = useState(224);
  const [rightWidth, setRightWidth] = useState(190);
  const resizeDragRef = useRef(null);
  useEffect(()=>{
    const onMove = e => {
      const drag = resizeDragRef.current;
      if(!drag) return;
      const delta = e.clientX - drag.startX;
      if(drag.side==="left")  setLeftWidth( Math.max(160, Math.min(400, drag.startWidth + delta)));
      if(drag.side==="right") setRightWidth(Math.max(140, Math.min(400, drag.startWidth - delta)));
    };
    const onUp = () => { resizeDragRef.current = null; document.body.style.cursor=""; };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup",   onUp);
    return ()=>{ window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
  }, []);


  // Notification preferences (persisted to sessionStorage, loaded once)
  const [notifPerms, setNotifPerms] = useState(() => getNotifPermission() || "default");
  // Re-sync permission state whenever it may have changed (e.g. user updated browser settings)
  React.useEffect(() => {
    const sync = () => setNotifPerms(getNotifPermission() || "default");
    sync();
    // Poll every 2s while Settings modal is open — catches Safari's delayed grant
    const id = setInterval(sync, 2000);
    return () => clearInterval(id);
  }, []);
  const [notifPrefs, setNotifPrefs] = useState(() => {
    try { return JSON.parse(localStorage.getItem("kc_notif_prefs") || "{}"); } catch { return {}; }
  });
  // notifPrefs: { mentions: bool, dms: bool, onlyWhenHidden: bool }
  const notifPrefsRef = React.useRef(notifPrefs);
  React.useEffect(() => { notifPrefsRef.current = notifPrefs; }, [notifPrefs]);
  const saveNotifPrefs = (p) => {
    setNotifPrefs(p);
    notifPrefsRef.current = p;
    localStorage.setItem("kc_notif_prefs", JSON.stringify(p));
  };

  // Listen for /ignore and /unignore events dispatched by the command handler
  useEffect(() => {
    const handler = (e) => {
      const { nick, add } = e.detail;
      setIgnoredNicks(prev => {
        const next = new Set(prev);
        add ? next.add(nick) : next.delete(nick);
        return next;
      });
    };
    window.addEventListener("irc-ignore", handler);
    return () => window.removeEventListener("irc-ignore", handler);
  }, []);

  useEffect(() => {
    const handler = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setShowQuickSwitch(s => !s);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const connections  = useRef({});  // networkId → WS handle
  const networksRef  = useRef({});  // always-current mirror of state.networks
  const myNickRef    = useRef({});  // always-current mirror of state.myNick
  const channelsRef  = useRef({});  // always-current mirror of state.channels
  const messagesRef  = useRef({});  // always-current mirror of state.messages
  const batchBufRef  = useRef({});  // netId+batchId → {type, chan, msgs[]}
  const namesBufRef  = useRef({});  // netId+chan → {nick: prefix} accumulator for 353/366
  const motdBufRef   = useRef({});  // netId → string[] accumulator for 375/372 → 376 grouping
  const whoisBufRef  = useRef({});  // netId → {nick, lines[]} accumulator for WHOIS response grouping
  const monitorUnsupportedRef = useRef({});  // netId → true if server returned 421 for MONITOR
  const bottomRef    = useRef(null);
  const msgsRef      = useRef(null);

  const { networks, networkOrder, channels, messages, unread,
          activeNet, activeChan, myNick, presence } = state;

  // Keep refs in sync with state so callbacks never close over stale values
  useEffect(() => { networksRef.current = networks; },  [networks]);
  useEffect(() => { myNickRef.current   = myNick; },    [myNick]);
  useEffect(() => { channelsRef.current = channels; },  [channels]);
  useEffect(() => { messagesRef.current  = messages; },  [messages]);
  // Persist network order to profile after initial load (gated by _netOrderReady)
  useEffect(() => {
    if (!_netOrderReady.current) return;
    const t = setTimeout(() => {
      fetch("/api/v1/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sidebar_network_order: JSON.stringify(networkOrder) }),
        credentials: "include",
      }).catch(() => {});
    }, 800);
    return () => clearTimeout(t);
  }, [networkOrder]);

  const MONO = { fontFamily:"'Inter var','Inter',sans-serif" };

  // ── helpers ────────────────────────────────────────────────────────────────
  const addSys = useCallback((netId, chan, text, subtype, t) => {
    dispatch({ type:"ADD_MSG", netId, chan,
      msg:{ type:"system", subtype, text, time: t ?? new Date().toISOString() } });
  }, []);

  const ensureChan = useCallback((netId, chan) => {
    dispatch({ type:"CHAN_JOIN", netId, chan });
    if (chan !== STATUS_CHAN && !isChanName(chan)) {
      const conn = connections.current[netId];
      if (conn?.ready && !monitorUnsupportedRef.current[netId]) conn.send(`MONITOR + ${chan}`);
    }
  }, []);

  // ── History loading ─────────────────────────────────────────────────────────
  // replayDoneRef: tracks which networks have finished BNC replay so we know
  // it's safe to trigger history fetches on new JOINs without racing the batch.
  const replayDoneRef = useRef({});
  // loadingChans: keys of channels currently fetching history (for UI feedback).
  const [loadingChans, setLoadingChans] = useState({});

  // loadChannelHistory — populate a channel/DM window with past messages.
  //
  // Sequence:
  //  1. Fetch up to `limit` entries from our own Postgres message log.
  //     If the channel already has messages (e.g. from the BNC ring-buffer
  //     replay), only fetch entries strictly older than the oldest one we
  //     have, so the two sets don't overlap.  PREPEND_MSGS deduplicates by
  //     id and content fingerprint as a safety net.
  //
  //  2. If the IRC server supports IRCv3 CHATHISTORY, send a CHATHISTORY
  //     LATEST request anchored to the newest log entry timestamp.  This
  //     fills any gap between the log and the live ring buffer — i.e. messages
  //     that arrived while we were disconnected and haven't made it to the DB
  //     yet, or that the server holds but we never received.
  //
  // The function is idempotent: a second call for the same key in the same
  // session is a no-op unless `force` is passed.  Call it:
  //   • after replay-done, for every open channel
  //   • when the user navigates to a channel (goTo / /msg)
  const loadedHistoryRef = useRef(new Set()); // keys loaded this session

  const loadChannelHistory = useCallback((netId, chan, { limit=150, force=false }={}) => {
    const key = `${netId}::${chan}`;
    if (!force && loadedHistoryRef.current.has(key)) return;
    if (force) loadedHistoryRef.current.delete(key);
    loadedHistoryRef.current.add(key);

    const isChannel = isChanName(chan);
    const isDM = !isChannel && chan !== STATUS_CHAN;

    // STATUS_CHAN history is loaded separately by loadServerHistory.
    if (!isChannel && !isDM) return;

    setLoadingChans(prev => ({...prev, [key]: true}));

    // Find the oldest timestamp already in state for this channel so we only
    // ask the log for entries that pre-date what the ring buffer gave us.
    // Only consider actual chat messages (type "message") — system events
    // (type "system", e.g. membership summaries from CHATHISTORY batches)
    // can have old historical timestamps that would incorrectly push the
    // cutoff far into the past and cause recent messages to be skipped.
    const existingMsgs = messagesRef.current[key] || [];
    const validTimes = existingMsgs
      .filter(m => m.type === "message")
      .map(m => (m.time ? new Date(m.time).getTime() : 0))
      .filter(t => t > 0);
    const oldestExisting = validTimes.length ? Math.min(...validTimes) : null;

    const params = new URLSearchParams({
      network_id: netId,
      limit: String(limit),
      order: "desc",
    });
    if (isChannel) params.set("channel", chan);
    // Direct messages: exact conversation match, so your own messages are
    // included and "bob" no longer matches "bobby".
    else if (isDM)  params.set("conversation", chan);
    // Fetch only entries that are strictly older than what we already have.
    if (oldestExisting !== null) {
      params.set("date_to_iso", new Date(oldestExisting).toISOString());
    }

    const clearLoading = () => setLoadingChans(prev => { const n={...prev}; delete n[key]; return n; });

    // Main history converter — only PRIVMSG/NOTICE; skip membership events
    // (JOIN/PART/QUIT/KICK/MODE).  Returning null lets .filter(Boolean) drop
    // them so they never appear in the historical backfill fetch.
    const toMsgLog = e => {
      if (e.type !== "PRIVMSG" && e.type !== "NOTICE") return null;
      return {
        type:   "message",
        nick:   e.nick,
        text:   e.text,
        time:   e.timestamp,
        id:     e.msgid || `log-${e.id}`,
        msgid:  e.msgid || "",
      };
    };

    // Membership converter — only JOIN/PART/QUIT/KICK/MODE; used for the
    // separate ring-buffer-window fetch that restores membership context.
    const toMembershipMsg = e => {
      const MEMBERSHIP_TYPES = new Set(["JOIN","PART","QUIT","KICK","MODE"]);
      if (!MEMBERSHIP_TYPES.has(e.type)) return null;
      return {
        type:    "system",
        subtype: "membership",
        nick:    e.nick,
        text:    e.text,
        time:    e.timestamp,
        id:      e.msgid || `log-${e.id}`,
        msgid:   e.msgid || "",
      };
    };

    fetch(`/api/v1/logs?${params}`, { credentials:"include" })
      .then(r => { if (!r.ok) throw new Error(`logs ${r.status}`); return r.json(); })
      .then(data => {
        clearLoading();
        if (!data?.entries?.length) return;
        const msgs = data.entries.map(toMsgLog).filter(Boolean);
        ensureChan(netId, chan);
        dispatch({ type:"PREPEND_MSGS", netId, chan, msgs });

        // IRCv3 CHATHISTORY gap-fill: ask the server for any messages newer
        // than our most-recent log entry.  This covers the window between the
        // last persisted message and the start of the live ring buffer.
        // With desc ordering the newest entry is first in the array.
        if (!isChannel) return;
        const newestLogTs = data.entries[0]?.timestamp;
        if (!newestLogTs) return;
        const conn = connections.current?.[netId];
        if (!conn?.ready) return;
        setTimeout(() => {
          conn.send(`CHATHISTORY LATEST ${chan} timestamp=${newestLogTs} 100`);
        }, 200);
      })
      .catch(() => {
        // A failed fetch must not mark the channel as loaded, or it would have
        // no history until a full page reload. Let the next visit retry.
        clearLoading();
        loadedHistoryRef.current.delete(key);
      });

    // JOIN/QUIT/PART/KICK/MODE events are filtered from BNC ring buffer replay
    // (no accurate timestamp at replay time) but are persisted in the log DB.
    // Fetch them for the relevant window so they appear in the channel view at
    // their correct logged timestamps.  Always run this fetch:
    //  • If we have messages, fetch from oldestExisting so events interleave
    //    correctly with the chat history.
    //  • If the ring buffer was empty (inactive channel), fall back to the
    //    last 24 hours so recent joins/parts are still visible.
    if (isChannel) {
      const fallbackSince = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const sinceTs = oldestExisting !== null
        ? new Date(oldestExisting - 1).toISOString()  // -1ms so boundary is inclusive
        : fallbackSince;
      const mParams = new URLSearchParams({
        network_id: netId,
        membership_only: "true",
        since: sinceTs,
        order: "asc",
        limit: "500",
        channel: chan,
      });
      fetch(`/api/v1/logs?${mParams}`, { credentials:"include" })
        .then(r => (r.ok ? r.json() : null))
        .then(data => {
          if (!data?.entries?.length) return;
          const msgs = data.entries.map(toMembershipMsg).filter(Boolean);
          if (msgs.length) dispatch({ type:"PREPEND_MSGS", netId, chan, msgs });
        })
        .catch(() => {});
    }
  }, [ensureChan, setLoadingChans]); // eslint-disable-line react-hooks/exhaustive-deps

  // loadServerHistory loads server-level log entries (channel="") for the
  // STATUS_CHAN — things like NickServ notices, server NOTICEs addressed
  // to the user nick, etc. Uses the server_only=true API filter.
  const loadServerHistory = useCallback((netId, { limit=150, force=false }={}) => {
    const key = `${netId}::${STATUS_CHAN}::server`;
    if (!force && loadedHistoryRef.current.has(key)) return;
    if (force) loadedHistoryRef.current.delete(key);
    loadedHistoryRef.current.add(key);

    const existingMsgs = messagesRef.current[`${netId}::${STATUS_CHAN}`] || [];
    const validTimes = existingMsgs
      .map(m => (m.time ? new Date(m.time).getTime() : 0))
      .filter(t => t > 0);
    const oldestExisting = validTimes.length ? Math.min(...validTimes) : null;

    const params = new URLSearchParams({
      network_id: netId,
      server_only: "true",
      limit: String(limit),
      order: "desc",
    });
    if (oldestExisting !== null) {
      params.set("date_to_iso", new Date(oldestExisting).toISOString());
    }

    fetch(`/api/v1/logs?${params}`, { credentials:"include" })
      .then(r => { if (!r.ok) throw new Error(`logs ${r.status}`); return r.json(); })
      .then(data => {
        if (!data?.entries?.length) return;
        const msgs = data.entries.map(e => ({
          type: "message",
          nick:  e.nick,
          text:  e.text,
          time:  e.timestamp,
          id:    e.msgid || `log-${e.id}`,
          msgid: e.msgid || "",
        }));
        ensureChan(netId, STATUS_CHAN);
        dispatch({ type:"PREPEND_MSGS", netId, chan:STATUS_CHAN, msgs });
      })
      .catch(() => { loadedHistoryRef.current.delete(key); });
  }, [ensureChan]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── IRC line handler ────────────────────────────────────────────────────────
  // Uses refs so it never needs to be recreated when state changes
  const handleLine = useCallback((netId, raw) => {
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
      case "001": {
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
        const msgObj={ type:"message", nick:from, text:displayText, time, id:tags.msgid||Math.random().toString(36), msgid:realMsgId(tags.msgid) };
        // If this message carries a batch tag, route it into the batch accumulator
        if (tags.batch) {
          const bkey=netId+"::"+tags.batch;
          if (batchBufRef.current[bkey]) {
            batchBufRef.current[bkey].msgs.push({chan, msg:msgObj});
            break; // held until BATCH end
          }
        }
        ensureChan(netId, chan);
        dispatch({ type:"ADD_MSG", netId, chan, msg:msgObj });
        // History for DMs is loaded when the user navigates to the window (goTo)
        // or opens it via /msg. Loading here would race with incoming messages.

        // ── Browser notifications ──────────────────────────────────────────────
        if (getNotifPermission() === "granted") {
          const prefs = notifPrefsRef.current;
          const onlyHidden = prefs.onlyWhenHidden !== false; // default true
          const tabVisible = !document.hidden;
          if (!onlyHidden || !tabVisible) {
            const myNick = myNickRef.current[netId] || "";
            const isDM = !isChanName(chan);
            const isMention = !isDM && myNick && msgObj.text &&
              msgObj.text.toLowerCase().includes(myNick.toLowerCase()) &&
              msgObj.nick !== myNick;
            const shouldNotify =
              (isDM   && prefs.dms      !== false) ||
              (isMention && prefs.mentions !== false);
            if (shouldNotify && msgObj.nick) {
              const title = isDM
                ? `DM from ${msgObj.nick}`
                : `${msgObj.nick} mentioned you in ${chan}`;
              const body = msgObj.text?.slice(0, 120) || "";
              try {
                if (typeof Notification !== "undefined") {
                  const n = new Notification(title, {
                    body,
                    icon: "/icons/icon-192.png",
                    tag: `kc-${netId}-${chan}`,
                  });
                  n.onclick = () => { window.focus(); n.close(); };
                }
              } catch(e) {}
            }
          }
        }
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
          lines: [`⦿ ${params[1]}  (${params[2]}@${params[3]})  —  ${params[5]||""}`]
        };
        break;
      }
      case "319": { const w=whoisBufRef.current[netId]; if(w) w.lines.push(`  Channels: ${params[2]||""}`); break; }
      case "312": { const w=whoisBufRef.current[netId]; if(w) w.lines.push(`  Server: ${params[2]}  (${params[3]||""})`); break; }
      case "330": { const w=whoisBufRef.current[netId]; if(w) w.lines.push(`  Account: ${params[2]}`); break; }
      case "313": { const w=whoisBufRef.current[netId]; if(w) w.lines.push(`  IRC Operator`); break; }
      case "320": { const w=whoisBufRef.current[netId]; if(w) w.lines.push(`  ${params[params.length-1]||"Network Administrator"}`); break; }
      case "671": { const w=whoisBufRef.current[netId]; if(w) w.lines.push(`  Secure connection`); break; }
      case "307": break; // Registered nick — redundant with Account field, suppress
      case "317": { // RPL_WHOISIDLE
        const w=whoisBufRef.current[netId];
        if(w) { const idle=parseInt(params[2]||0); const h=Math.floor(idle/3600),m=Math.floor((idle%3600)/60),s=idle%60; w.lines.push(`  Idle: ${h?h+"h ":""}${m?m+"m ":""}${s}s`); }
        break;
      }
      case "318": { // RPL_ENDOFWHOIS — flush buffer
        const w=whoisBufRef.current[netId];
        delete whoisBufRef.current[netId];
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
      case "305": case "306": ensureChan(netId,STATUS_CHAN); sys(STATUS_CHAN,params[params.length-1]); break;
      case "381": ensureChan(netId,STATUS_CHAN); sys(STATUS_CHAN,`★ ${params[params.length-1]}`); break;
      case "491": case "464": ensureChan(netId,STATUS_CHAN); sys(STATUS_CHAN,`⚠ OPER failed: ${params[params.length-1]}`); break;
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
        if (text421 && text421 !== me) { ensureChan(netId, STATUS_CHAN); sys(STATUS_CHAN, text421); }
        break;
      }
      case "ERROR":
        dispatch({ type:"NET_STATUS", id:netId, status:"error", msg:params[0]||"" });
        ensureChan(netId,STATUS_CHAN); sys(STATUS_CHAN,`ERROR: ${params[0]||""}`);
        break;

      default:
        if (/^\d+$/.test(command)) {
          const text=params[params.length-1]||"";
          // Suppress uninteresting numerics; show everything else as plain text
          // (no [NNN] prefix — the number is IRC protocol noise, not useful to users).
          if (!["333","005","004","002","003","001","730","731","732","733"].includes(command)&&text&&text!==me) {
            ensureChan(netId,STATUS_CHAN); sys(STATUS_CHAN, text);
          }
        }
        break;
    }
  }, [addSys, ensureChan]); // stable — reads live data via refs

  // ── connect / disconnect ───────────────────────────────────────────────────
  const connectNetwork = useCallback((net) => {
    if (!net?.id) return;
    // Always tear down and rebuild — the existing handle may have a dead
    // internal reconnect loop even if it hasn't been garbage collected.
    connections.current[net.id]?.close();
    delete connections.current[net.id];

    ensureChan(net.id, STATUS_CHAN);

    const conn = openWS({
      networkId:   net.id,
      onLine:      line => handleLine(net.id, line),
      onDisconnect: () => {
        dispatch({ type:"NET_STATUS", id:net.id, status:"disconnected" });
        // Don't remove from connections.current — the handle is reused on reconnect
      },
      onReconnect: () => {
        // WS reconnected after a drop — clear disconnected status and
        // re-enter replay mode so unread badges aren't inflated by the replay.
        dispatch({ type:"NET_STATUS", id:net.id, status:"connected" });
        dispatch({ type:"REPLAY_START", netId: net.id });
      },
      onAuthExpired: () => {
        // JWT expired — all retries will fail. Force logout so the user
        // gets back to the login screen and gets a fresh token.
        onLogout?.();
      },
    });
    connections.current[net.id] = conn;
  }, [handleLine, addSys, ensureChan]);

  // reconnectNetwork reconnects the WebSocket to the BNC.
  // It only tells the BNC to reconnect to IRC if the BNC itself is disconnected.
  // Most of the time (browser tab waking up, WS drop) the BNC is still on IRC
  // and we just need a fresh WebSocket — calling API.connectNetwork unnecessarily
  // drops the IRC session and causes a visible quit/rejoin.
  const reconnectNetwork = useCallback((net) => {
    if (!net?.id) return;
    const bncStatus = networksRef.current[net.id]?.status;
    const bncOnIRC  = bncStatus === "connected";
    if (!bncOnIRC) {
      // BNC itself is offline — tell it to reconnect to IRC too
      addSys(net.id, STATUS_CHAN, `Connecting to ${net.name} (${net.host}:${net.port})…`);
      API.connectNetwork(net.id).catch(()=>{});
    }
    connectNetwork(net);
  }, [connectNetwork, addSys]);

  const disconnectNetwork = useCallback((netId) => {
    // Tell the BNC backend to drop the upstream IRC connection (no reconnect)
    API.disconnectNetwork(netId).catch(()=>{});
    // Close our local WS
    connections.current[netId]?.close();
    delete connections.current[netId];
    dispatch({ type:"NET_STATUS", id:netId, status:"disconnected" });
  }, []);

  // ── load networks on mount ─────────────────────────────────────────────────
  useEffect(() => {
    API.listNetworks()
      .then(nets => {
        if (!Array.isArray(nets)) return;
        nets.forEach(net => {
          dispatch({ type:"NET_ADD", net });
          // connectNetwork reads net directly (not from state), so safe to call immediately
          connectNetwork(net);
        });
        // Apply saved network order if present, placing any new networks at the end
        try {
          const saved = JSON.parse(_currentUser?.sidebar_network_order || "[]");
          if (Array.isArray(saved) && saved.length > 0) {
            const netIds = nets.map(n => n.id);
            const reordered = [
              ...saved.filter(id => netIds.includes(id)),
              ...netIds.filter(id => !saved.includes(id)),
            ];
            dispatch({ type:"NET_REORDER", order: reordered });
          }
        } catch {}
        _netOrderReady.current = true;
      })
      .catch(() => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // intentionally run once on mount only

  // ── WS watchdog ────────────────────────────────────────────────────────────
  // Belt-and-suspenders: every 10s check that every network has a live WS.
  // If the internal reconnect loop has silently died (browser suspension,
  // timer throttling, etc.) this will kick a fresh connection.
  // We skip handles that are already connecting (CONNECTING readyState or a
  // pending retry timer) to avoid tearing down an in-progress attempt.
  useEffect(() => {
    const id = setInterval(() => {
      Object.entries(connections.current).forEach(([netId, conn]) => {
        if (!conn.ready && !conn.connecting) {
          const net = networksRef.current[netId];
          if (net) connectNetwork(net);
        }
      });
    }, 10000);
    return () => clearInterval(id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── scroll to bottom ───────────────────────────────────────────────────────
  const activeChanName = activeNet ? activeChan[activeNet] : null;
  const activeMsgKey   = activeNet&&activeChanName ? CHAN_KEY(activeNet,activeChanName) : null;
  const activeMsgs     = (activeMsgKey ? (messages[activeMsgKey]||[]) : []).filter(m=>{
    if (m.nick && ignoredNicks.has(m.nick)) return false;
    // Status channel: suppress regular user PRIVMSG that got misrouted via stale ring buffer.
    // Legitimate server messages come from hostnames (contain ".") or have no nick.
    // System messages (joins, parts, notices) are always shown.
    if (activeChanName===STATUS_CHAN && m.type==="message" && m.nick && !m.nick.includes(".")) return false;
    return true;
  });

  // ── Scroll management ──────────────────────────────────────────────────────
  const [newMsgCount, setNewMsgCount] = useState(0);
  const isAtBottomRef = useRef(true);

  const scrollToBottom = useCallback((smooth=false) => {
    const el = msgsRef.current;
    if (!el) return;
    if (smooth) el.scrollTop = el.scrollHeight; // instant on mobile too
    else el.scrollTop = el.scrollHeight;
    setNewMsgCount(0);
    isAtBottomRef.current = true;
  }, []);

  // Scroll to bottom whenever the active channel changes, reset badge
  const shouldPinBottomRef = useRef(false);
  useEffect(() => {
    setNewMsgCount(0);
    prevMsgLenRef.current = 0;
    // Pin-to-bottom mode: any content height change will re-scroll until the
    // user manually scrolls up or 3 s passes (covers async snippet fetches).
    shouldPinBottomRef.current = true;
    const timer = setTimeout(() => { shouldPinBottomRef.current = false; }, 3000);
    requestAnimationFrame(() => scrollToBottom());
    return () => clearTimeout(timer);
  }, [activeNet, activeChanName]); // eslint-disable-line react-hooks/exhaustive-deps

  // Re-scroll when an inline image finishes loading (ResizeObserver misses scrollHeight growth)
  const onMediaLoad = useCallback(() => {
    if (shouldPinBottomRef.current || isAtBottomRef.current) scrollToBottom();
  }, [scrollToBottom]); // eslint-disable-line react-hooks/exhaustive-deps

  // Re-scroll when content height changes while pinned (e.g. snippets loading)
  useEffect(() => {
    const el = msgsRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      if (shouldPinBottomRef.current || isAtBottomRef.current) scrollToBottom();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [activeNet, activeChanName, scrollToBottom]); // eslint-disable-line react-hooks/exhaustive-deps

  // When new messages arrive: scroll if at bottom, else increment badge
  const prevMsgLenRef = useRef(0);
  useEffect(() => {
    const len = activeMsgs.length;
    if (len === 0) { prevMsgLenRef.current = 0; return; }
    const added = len - prevMsgLenRef.current;
    prevMsgLenRef.current = len;
    if (added <= 0) return; // history prepend — don't badge, scroll handled by channel switch
    if (isAtBottomRef.current) {
      scrollToBottom();
    } else {
      setNewMsgCount(n => n + added);
    }
  }, [activeMsgs.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Track whether user is scrolled to the bottom
  useEffect(() => {
    const el = msgsRef.current;
    if (!el) return;
    const onScroll = () => {
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
      isAtBottomRef.current = atBottom;
      if (atBottom) setNewMsgCount(0);
      // If user scrolls up, cancel pin-to-bottom mode
      if (!atBottom) shouldPinBottomRef.current = false;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [activeNet, activeChanName]); // re-attach when channel changes
  useEffect(() => {
    if (activeNet&&activeChanName)
      dispatch({ type:"CLEAR_UNREAD", netId:activeNet, chan:activeChanName });
  }, [activeNet, activeChanName]);

  // ── command handler ────────────────────────────────────────────────────────
  const handleSend = useCallback((text) => {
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

    if (!text.startsWith("/")) {
      if (!conn?.ready) { sys("Not connected. Type /connect to connect."); return; }
      if (!chan||chan===STATUS_CHAN) { sys("Join a channel first (/join #channel)."); return; }
      conn.send(`PRIVMSG ${chan} :${text}`);
      dispatch({ type:"ADD_MSG", netId, chan, msg:{
        type:"message", nick:me, text, time:new Date().toISOString(), id:Math.random().toString(36)
      }});
      return;
    }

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

      default:
        sys(`Unknown command: ${cmd}  (type /help)`);
    }
  }, [activeNet, activeChanName, addSys, ensureChan, connectNetwork, reconnectNetwork, disconnectNetwork]);
  // Note: reads networks/myNick/channels via refs — not in dep array on purpose

  const handlePhotoUpload = useCallback(async (file) => {
    // Detect HEIC/HEIF by type, extension, or ISOBMFF magic bytes (bytes 4-7 = "ftyp")
    const detectHeic = async () => {
      if (file.type === "image/heic" || file.type === "image/heif") return true;
      if (/\.(heic|heif)$/i.test(file.name)) return true;
      try {
        const buf = new Uint8Array(await file.slice(0, 12).arrayBuffer());
        const ftyp = String.fromCharCode(buf[4], buf[5], buf[6], buf[7]);
        if (ftyp !== "ftyp") return false;
        const brand = String.fromCharCode(buf[8], buf[9], buf[10], buf[11]);
        return ["heic","heis","heix","hevc","hevx","mif1","msf1"].includes(brand);
      } catch { return false; }
    };
    const isHeic = await detectHeic();
    try {
      let uploadFile = file;
      if (isHeic) {
        addSys(activeNet, activeChanName||STATUS_CHAN, "Converting HEIC photo…");
        uploadFile = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onerror = () => reject(reader.error);
          reader.onload = () => {
            const img = new Image();
            img.onerror = () => reject(new Error("Browser cannot decode HEIC on this platform. Please convert to JPEG or PNG first."));
            img.onload = () => {
              const canvas = document.createElement("canvas");
              canvas.width  = img.naturalWidth;
              canvas.height = img.naturalHeight;
              canvas.getContext("2d").drawImage(img, 0, 0);
              canvas.toBlob(blob => {
                if (blob) resolve(new File([blob], file.name.replace(/\.(heic|heif)$/i, ".jpg"), { type: "image/jpeg" }));
                else reject(new Error("Canvas JPEG conversion failed"));
              }, "image/jpeg", 0.92);
            };
            img.src = reader.result;
          };
          reader.readAsDataURL(file);
        });
      }
      const data = await API.uploadPhoto(uploadFile);
      if (data.error) { addSys(activeNet, activeChanName||STATUS_CHAN, `Photo upload failed: ${data.error}`); return; }
      const url = window.location.origin + data.url;
      handleSend(url);
    } catch (e) {
      addSys(activeNet, activeChanName||STATUS_CHAN, `Photo upload failed: ${e.message||e}`);
    }
  }, [activeNet, activeChanName, addSys, handleSend]);

  const handleCodeUpload = useCallback(async (code, lang) => {
    try {
      const data = await API.uploadSnippet(code, lang);
      if (data.error) { addSys(activeNet, activeChanName||STATUS_CHAN, `Code upload failed: ${data.error}`); return; }
      const url = window.location.origin + data.url;
      handleSend(url);
    } catch (e) {
      addSys(activeNet, activeChanName||STATUS_CHAN, `Code upload failed: ${e.message||e}`);
    }
  }, [activeNet, activeChanName, addSys, handleSend]);

  // ── derived ────────────────────────────────────────────────────────────────
  const activeNetObj  = activeNet ? networks[activeNet] : null;
  const activeChanObj = activeMsgKey ? (channels[activeMsgKey]||{}) : {};
  const activeMembers = activeChanObj.members || {};
  const activeTopic   = activeChanObj.topic   || "";
  const currentNick   = activeNet ? (myNick[activeNet]||"") : "";
  const isConnected   = activeNetObj?.status==="connected";
  const isStatusChan  = activeChanName===STATUS_CHAN;

  const owners  = Object.entries(activeMembers).filter(([,p])=>p==="~");
  const admins  = Object.entries(activeMembers).filter(([,p])=>p==="&");
  const ops     = Object.entries(activeMembers).filter(([,p])=>p==="@");
  const halfop  = Object.entries(activeMembers).filter(([,p])=>p==="%");
  const voiced  = Object.entries(activeMembers).filter(([,p])=>p==="+");
  const normal  = Object.entries(activeMembers).filter(([,p])=>!p);

  // Am I an op (or higher) in the active channel?
  const myPrefix = currentNick ? (activeMembers[currentNick]||"") : "";
  const amIop = myPrefix==="~"||myPrefix==="&"||myPrefix==="@";

  const theme = appTheme || "dark";
  const T = THEMES[theme] || THEMES.dark;
  const toggleTheme = appToggleTheme || (() => {});

  return (
    <ThemeCtx.Provider value={T}>
    <div style={{display:"flex",height:"100%",width:"100%",background:T.bg,
      overflow:"hidden",color:T.text,fontFamily:"'Inter var','Inter',sans-serif"}}>


      {showQuickSwitch&&(
        <QuickSwitcherModal
          channels={channels}
          networks={networks}
          networkOrder={networkOrder}
          onClose={()=>setShowQuickSwitch(false)}
          onSelect={(netId, chan)=>{
            dispatch({type:"SET_ACTIVE_NET",id:netId});
            dispatch({type:"SET_ACTIVE_CHAN",netId,chan});
            dispatch({type:"CLEAR_UNREAD",netId,chan});
            setShowQuickSwitch(false);
            setTimeout(()=>loadChannelHistory(netId,chan),100);
          }}
        />
      )}

      {showLogs&&(
        <UserSettingsModal onClose={()=>setShowLogs(false)}
          notifPerms={notifPerms} setNotifPerms={setNotifPerms}
          notifPrefs={notifPrefs} saveNotifPrefs={saveNotifPrefs}
          compactMode={compactMode} setCompactMode={setCompactMode}
          currentUser={me}
          onUpdated={updated=>{ setMe(updated); delete _avatarCache[updated.username]; }}
          onLogout={onLogout}
          theme={theme}
          onSelectTheme={appSetTheme}
          initialTab={settingsInitTab}
        />
      )}

      {showAddNet&&(
        <AddNetworkModal
          onClose={()=>setShowAddNet(false)}
          onAdded={net=>{
            dispatch({ type:"NET_ADD", net });
            dispatch({ type:"SET_ACTIVE_NET", id:net.id });
            setShowAddNet(false);
            // Backend already started the BNC connection via AddNetwork —
            // just open the WS, don't call /connect again (would double-connect)
            setTimeout(() => connectNetwork(net), 50);
          }}
        />
      )}

      {netSettings&&(
        <NetworkSettingsModal
          net={netSettings}
          onClose={()=>setNetSettings(null)}
          onSaved={updated=>{
            dispatch({ type:"NET_UPDATE", net:updated });
            setNetSettings(null);
            // If the network was connected, offer to reconnect — but never force it.
            const wasConnected = networks[updated.id]?.status==="connected";
            if (wasConnected) {
              if (window.confirm(`Settings saved. Reconnect to ${updated.name} now to apply changes?`)) {
                disconnectNetwork(updated.id);
                setTimeout(() => reconnectNetwork(updated), 800);
              }
            }
          }}
          onDelete={id=>{
            disconnectNetwork(id);
            dispatch({ type:"NET_REMOVE", id });
            setNetSettings(null);
          }}
        />
      )}

      {/* User context menu popup — click on a member in the user list */}
      {userMenu&&(
        <UserMenuPopup
          menu={userMenu}
          onClose={()=>setUserMenu(null)}
          myPrefix={myPrefix}
          currentNick={currentNick}
          onSend={(netId, cmd) => {
            // Route commands directly through the connection for the given network
            const conn = connections.current[netId];
            if (!conn?.ready) return;
            // Re-use handleSend but we need to temporarily ensure context —
            // since the popup always acts on the active channel, handleSend works directly
            handleSend(cmd);
          }}
        />
      )}

      {/* Context menu for network (left-click or right-click) */}
      {ctxMenu&&(
        <div style={{position:"fixed",inset:0,zIndex:220}} onClick={()=>setCtxMenu(null)}>
          <div style={{position:"fixed",left:ctxMenu.x,top:ctxMenu.y,zIndex:221,
            background:T.bgPanel,border:`1px solid ${T.border}`,
            borderRadius:6,boxShadow:"0 4px 20px #0006",minWidth:175,padding:4}}
            onClick={e=>e.stopPropagation()}>
            {/* Header */}
            <div style={{padding:"6px 12px 4px",borderBottom:`1px solid ${T.borderFaint}`,marginBottom:2}}>
              <div style={{display:"flex",alignItems:"center",gap:6}}>
                <StatusDot status={ctxMenu.net.status||"disconnected"}/>
                <span style={{fontSize:14,fontWeight:700,color:T.textBright}}>{ctxMenu.net.name}</span>
              </div>
              <span style={{fontSize:12,color:T.textFaint,fontFamily:"'Inter var','Inter',sans-serif"}}>
                {ctxMenu.net.host}:{ctxMenu.net.port}
              </span>
            </div>
            <CtxItem icon="⚙" label="Edit Settings" onClick={()=>{setNetSettings(ctxMenu.net);setCtxMenu(null);}}/>
            {(ctxMenu.net.status==="disconnected"||ctxMenu.net.status==="error")&&(
              <CtxItem icon="⚡" label="Connect to IRC" color={T.green} onClick={()=>{reconnectNetwork(ctxMenu.net);setCtxMenu(null);}}/>
            )}
            {ctxMenu.net.status==="connected"&&(
              <CtxItem icon="✕" label="Disconnect from IRC" color={T.red} onClick={()=>{disconnectNetwork(ctxMenu.net.id);setCtxMenu(null);}}/>
            )}
            <div style={{borderTop:`1px solid ${T.borderFaint}`,margin:"4px 0 2px",padding:"4px 12px 2px"}}>
              <span style={{fontSize:11,color:T.textFaint,fontFamily:"'Inter var','Inter',sans-serif",userSelect:"none"}}>Sort Channels</span>
            </div>
            {[["alpha","⇅","Alphabetical"],["recent","🕐","Recent Activity"],["manual","⠿","Manual Order"]].map(([mode,icon,label])=>(
              <CtxItem key={mode} icon={(chanSortMode[ctxMenu.net.id]||"alpha")===mode?"✓":icon} label={label}
                color={(chanSortMode[ctxMenu.net.id]||"alpha")===mode?T.accent:undefined}
                onClick={()=>{setChanSortMode(prev=>({...prev,[ctxMenu.net.id]:mode}));setCtxMenu(null);}}/>
            ))}
          </div>
        </div>
      )}

      {/* ── Channel context menu ── */}
      {chanCtxMenu&&(
        <div style={{position:"fixed",inset:0,zIndex:220}} onClick={()=>setChanCtxMenu(null)}>
          <div style={{position:"fixed",left:chanCtxMenu.x,top:chanCtxMenu.y,zIndex:221,
            background:T.bgPanel,border:`1px solid ${T.border}`,
            borderRadius:6,boxShadow:"0 4px 20px #0006",minWidth:160,padding:4}}
            onClick={e=>e.stopPropagation()}>
            {/* Header */}
            <div style={{padding:"6px 12px 4px",borderBottom:`1px solid ${T.borderFaint}`,
              marginBottom:2}}>
              <span style={{...MONO,fontSize:12,color:T.textDim}}>{chanCtxMenu.chan}</span>
            </div>
            <CtxItem icon={isStarred(chanCtxMenu.netId,chanCtxMenu.chan)?"★":"☆"}
              label={isStarred(chanCtxMenu.netId,chanCtxMenu.chan)?"Unstar":"Star"}
              onClick={()=>{toggleStar(chanCtxMenu.netId,chanCtxMenu.chan);setChanCtxMenu(null);}}/>
            <CtxItem icon={isMuted(chanCtxMenu.netId,chanCtxMenu.chan)?"🔔":"🔕"}
              label={isMuted(chanCtxMenu.netId,chanCtxMenu.chan)?"Unmute":"Mute"}
              onClick={()=>{toggleMute(chanCtxMenu.netId,chanCtxMenu.chan);setChanCtxMenu(null);}}/>
            <CtxItem icon="⚑"
              label={isDefault(chanCtxMenu.netId,chanCtxMenu.chan)?"Remove Default":"Set as Default"}
              onClick={()=>{toggleDefault(chanCtxMenu.netId,chanCtxMenu.chan);setChanCtxMenu(null);}}/>
            {chanCtxMenu.left ? (
              <CtxItem color={T.green} icon="↩" label="Rejoin Channel" onClick={()=>{
                const c=connections.current[chanCtxMenu.netId];
                if (c) c.send(`JOIN ${chanCtxMenu.chan}`);
                setChanCtxMenu(null);
              }}/>
            ) : (
              <CtxItem color={T.red} icon="✕" label="Leave Channel" onClick={()=>{
                const c=connections.current[chanCtxMenu.netId];
                if (c) c.send(`PART ${chanCtxMenu.chan} :Leaving`);
                setChanCtxMenu(null);
              }}/>
            )}
            <CtxItem icon="🗑" label="Close & Remove" color={T.textDim} onClick={()=>{
              dispatch({type:"CHAN_PART_REMOVE",netId:chanCtxMenu.netId,chan:chanCtxMenu.chan});
              setChanCtxMenu(null);
            }}/>
          </div>
        </div>
      )}

      {/* ── DM context menu ── */}
      {dmCtxMenu&&(
        <div style={{position:"fixed",inset:0,zIndex:220}} onClick={()=>setDmCtxMenu(null)}>
          <div style={{position:"fixed",left:dmCtxMenu.x,top:dmCtxMenu.y,zIndex:221,
            background:T.bgPanel,border:`1px solid ${T.border}`,
            borderRadius:6,boxShadow:"0 4px 20px #0006",minWidth:160,padding:4}}
            onClick={e=>e.stopPropagation()}>
            {/* Header */}
            <div style={{padding:"6px 12px 4px",borderBottom:`1px solid ${T.borderFaint}`,
              marginBottom:2,display:"flex",alignItems:"center",gap:8}}>
              <Avatar nick={dmCtxMenu.nick} size={20}/>
              <span style={{fontSize:14,fontWeight:600,color:T.textBright}}>{dmCtxMenu.nick}</span>
            </div>
            <CtxItem icon={isStarred(dmCtxMenu.netId,dmCtxMenu.nick)?"★":"☆"}
              label={isStarred(dmCtxMenu.netId,dmCtxMenu.nick)?"Unstar":"Star"}
              onClick={()=>{toggleStar(dmCtxMenu.netId,dmCtxMenu.nick);setDmCtxMenu(null);}}/>
            <CtxItem icon={isMuted(dmCtxMenu.netId,dmCtxMenu.nick)?"🔔":"🔕"}
              label={isMuted(dmCtxMenu.netId,dmCtxMenu.nick)?"Unmute":"Mute"}
              onClick={()=>{toggleMute(dmCtxMenu.netId,dmCtxMenu.nick);setDmCtxMenu(null);}}/>
            <CtxItem icon="✉" label="Send Message" onClick={()=>{
              dispatch({type:"SET_ACTIVE_NET",id:dmCtxMenu.netId});
              dispatch({type:"SET_ACTIVE_CHAN",netId:dmCtxMenu.netId,chan:dmCtxMenu.nick});
              setDmCtxMenu(null);
            }}/>
            <CtxItem icon="ℹ" label="WHOIS" onClick={()=>{
              const c=connections.current[dmCtxMenu.netId];
              if (c) { c.send(`WHOIS ${dmCtxMenu.nick}`); ensureChan(dmCtxMenu.netId,dmCtxMenu.nick); dispatch({type:"SET_ACTIVE_NET",id:dmCtxMenu.netId}); dispatch({type:"SET_ACTIVE_CHAN",netId:dmCtxMenu.netId,chan:dmCtxMenu.nick}); }
              setDmCtxMenu(null);
            }}/>
            <CtxItem icon="🔇" label="Ignore" color={T.textDim} onClick={()=>{
              setIgnoredNicks(prev=>{const n=new Set(prev);n.add(dmCtxMenu.nick);return n;});
              setDmCtxMenu(null);
            }}/>
            <CtxItem icon="🗑" label="Close" color={T.textDim} onClick={()=>{
              if (!monitorUnsupportedRef.current[dmCtxMenu.netId]) connections.current[dmCtxMenu.netId]?.send(`MONITOR - ${dmCtxMenu.nick}`);
              dispatch({type:"CHAN_PART_REMOVE",netId:dmCtxMenu.netId,chan:dmCtxMenu.nick});
              setDmCtxMenu(null);
            }}/>
          </div>
        </div>
      )}

      {/* ── Message nick context menu ── */}
      {msgNickMenu&&(
        <div style={{position:"fixed",inset:0,zIndex:220}} onClick={()=>setMsgNickMenu(null)}>
          <div style={{position:"fixed",left:msgNickMenu.x,top:msgNickMenu.y,zIndex:221,
            background:T.bgPanel,border:`1px solid ${T.border}`,
            borderRadius:6,boxShadow:"0 4px 20px #0006",minWidth:160,padding:4}}
            onClick={e=>e.stopPropagation()}>
            {/* Header */}
            <div style={{padding:"6px 12px 5px",borderBottom:`1px solid ${T.borderFaint}`,
              marginBottom:2,display:"flex",alignItems:"center",gap:8}}>
              <Avatar nick={msgNickMenu.nick} size={22}/>
              <span style={{fontSize:15,fontWeight:700,color:T.textBright}}>{msgNickMenu.nick}</span>
            </div>
            <CtxItem icon="✉" label="Message" onClick={()=>{
              // Open or navigate to DM
              const netId=msgNickMenu.netId, nick=msgNickMenu.nick;
              const k=`${netId}::${nick}`;
              if (!channels[k]) dispatch({type:"CHAN_JOIN",netId,chan:nick});
              dispatch({type:"SET_ACTIVE_NET",id:netId});
              dispatch({type:"SET_ACTIVE_CHAN",netId,chan:nick});
              setMsgNickMenu(null);
            }}/>
            <CtxItem icon="ℹ" label="WHOIS" onClick={()=>{
              const c=connections.current[msgNickMenu.netId];
              if (c) { c.send(`WHOIS ${msgNickMenu.nick}`); ensureChan(msgNickMenu.netId,msgNickMenu.nick); dispatch({type:"SET_ACTIVE_NET",id:msgNickMenu.netId}); dispatch({type:"SET_ACTIVE_CHAN",netId:msgNickMenu.netId,chan:msgNickMenu.nick}); }
              setMsgNickMenu(null);
            }}/>
            <CtxItem icon="🔇" label="Ignore" color={T.textDim} onClick={()=>{
              setIgnoredNicks(prev=>{const n=new Set(prev);n.add(msgNickMenu.nick);return n;});
              setMsgNickMenu(null);
            }}/>
          </div>
        </div>
      )}

      {/* ── Mobile overlay ── */}
      {sidebarOpen&&isMobile&&(
        <div onClick={()=>setSidebarOpen(false)}
          style={{position:"fixed",inset:0,background:"#00000060",zIndex:200}} />
      )}

      {/* ── Sidebar ── */}
      {(!isMobile&&showLeftSidebar||sidebarOpen)&&<div style={{
          width:isMobile?224:leftWidth,flexShrink:0,background:T.bgSide,borderRight:`1px solid ${T.border}`,
          display:"flex",flexDirection:"column",overflow:"hidden",
          ...(isMobile?{position:"fixed",top:0,left:0,height:"100dvh",zIndex:210,
            boxShadow:"4px 0 24px #00000060"}:{}),
        }}>

        {/* Logo + unread filter + mobile close */}
        <div style={{padding:"13px 14px 10px",borderBottom:`1px solid ${T.border}`,flexShrink:0,
          display:"flex",alignItems:"center",justifyContent:"space-between"}}>
          <div>
            <div style={{fontWeight:800,fontSize:16,letterSpacing:"-0.3px",color:T.textBright,
              fontFamily:"'Inter var','Inter',sans-serif",display:"flex",alignItems:"center",gap:8}}>
              <div style={{width:22,height:22,borderRadius:6,background:"linear-gradient(135deg,#7eb8f7,#7ef7d0)",
                display:"flex",alignItems:"center",justifyContent:"center",fontSize:13,fontWeight:900,color:"#0a1628"}}>K</div>
              KoreChat
              <button title={unreadOnly?"Show all channels":"Show unread only"}
                onClick={()=>setUnreadOnly(v=>!v)}
                style={{background:unreadOnly?T.accentBg:"transparent",border:`1px solid ${unreadOnly?T.accentDim:T.border}`,
                  borderRadius:5,color:unreadOnly?T.accent:T.textDim,fontSize:12,cursor:"pointer",
                  padding:"2px 7px",lineHeight:1,fontFamily:"'Inter var','Inter',sans-serif",
                  fontWeight:unreadOnly?700:400,flexShrink:0,transition:"all 0.15s"}}
                onMouseEnter={e=>{if(!unreadOnly)e.currentTarget.style.borderColor=T.accent;}}
                onMouseLeave={e=>{if(!unreadOnly)e.currentTarget.style.borderColor=T.border;}}>
                ● unread
              </button>
            </div>
            <div style={{fontSize:10,color:T.textGhost,marginTop:2,paddingLeft:30,
              fontFamily:"'Inter var','Inter',sans-serif",letterSpacing:"0.06em"}}>IRCv3</div>
          </div>
          {/* Mobile close button */}
          {isMobile&&(
            <button onClick={()=>setSidebarOpen(false)}
              style={{background:"transparent",border:"none",color:T.textDim,
                fontSize:21,cursor:"pointer",padding:"2px 4px",lineHeight:1}}>
              ✕
            </button>
          )}
        </div>

        {/* Add network button */}
        <button onClick={()=>setShowAddNet(true)}
          style={{margin:"8px 10px 4px",padding:"8px 12px",background:T.accentBg,
            border:`1px solid ${T.accentDim}`,borderRadius:6,color:T.accent,fontSize:14,
            cursor:"pointer",textAlign:"left",fontFamily:"'Inter var','Inter',sans-serif",
            display:"flex",alignItems:"center",gap:6,flexShrink:0}}
          onMouseEnter={e=>{e.currentTarget.style.background=T.accentBg2;}}
          onMouseLeave={e=>{e.currentTarget.style.background=T.accentBg;}}>
          ⊕ Add Network
        </button>

        {/* Network / channel list */}
        <div style={{flex:1,overflowY:"auto",paddingTop:4}}>
          {networkOrder.length===0&&(
            <div style={{...MONO,padding:"20px 14px",fontSize:13,color:T.textFaint,
              textAlign:"center",lineHeight:1.8}}>
              No networks yet.<br/>Click ⊕ Add Network<br/>to connect to IRC.
            </div>
          )}
          {/* ── All Unreads ── */}
          {(() => {
            const allUnreadItems = [];
            for (const netId of networkOrder) {
              const net = networks[netId];
              if (!net) continue;
              const allKeys = Object.keys(channels).filter(k => k.startsWith(netId + "::"));
              for (const k of allKeys) {
                const chanName = k.split("::")[1];
                if (chanName === STATUS_CHAN) continue;
                const count = unread[k] || 0;
                if (count > 0 && !isMuted(netId, chanName)) {
                  allUnreadItems.push({ netId, net, chanName, count });
                }
              }
            }
            if (allUnreadItems.length === 0) return null;
            allUnreadItems.sort((a, b) => b.count - a.count);
            const totalUnread = allUnreadItems.reduce((s, x) => s + x.count, 0);
            const sectionOpen = collapsed["all_unreads"] !== false;
            const toggleSection = () => setCollapsed(c => ({ ...c, all_unreads: c.all_unreads === false ? true : false }));
            return (
              <div style={{ marginBottom: 6 }}>
                <SectionHeader label="All Unreads" open={sectionOpen} onToggle={toggleSection} compact={compactMode} unread={totalUnread} />
                {sectionOpen && allUnreadItems.map(({ netId, net, chanName, count }) => {
                  const isActive = netId === activeNet && activeChan[netId] === chanName;
                  return (
                    <div key={CHAN_KEY(netId, chanName)}
                      onClick={() => {
                        dispatch({ type: "SET_ACTIVE_NET", id: netId });
                        dispatch({ type: "SET_ACTIVE_CHAN", netId, chan: chanName });
                        dispatch({ type: "CLEAR_UNREAD", netId, chan: chanName });
                        setSidebarOpen(false);
                        setTimeout(() => loadChannelHistory(netId, chanName), 100);
                      }}
                      style={{ display: "flex", alignItems: "center", padding: compactMode ? "2px 10px 2px 22px" : "3px 10px 3px 22px",
                        cursor: "pointer", borderRadius: 4, margin: "0 4px",
                        background: isActive ? T.accentBg2 : "transparent" }}
                      onMouseEnter={e => e.currentTarget.style.background = isActive ? T.accentBg2 : T.border}
                      onMouseLeave={e => e.currentTarget.style.background = isActive ? T.accentBg2 : "transparent"}>
                      <span style={{ ...MONO, fontSize: 12, flex: 1, overflow: "hidden", textOverflow: "ellipsis",
                        whiteSpace: "nowrap", color: isActive ? T.accent : T.textBright }}>
                        <span style={{ color: T.textFaint, fontSize: 10, marginRight: 5 }}>{net.name}</span>
                        {chanName}
                      </span>
                      {!isActive && (
                        <span style={{ background: T.accent, color: T.bg, fontSize: 11, fontWeight: 800,
                          borderRadius: 10, padding: "1px 5px", minWidth: 17, textAlign: "center", flexShrink: 0,
                          fontFamily: "'Inter var','Inter',sans-serif" }}>
                          {count > 99 ? "99+" : count}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })()}
          {networkOrder.map(netId => {
            const net=networks[netId];
            if (!net) return null;
            const isActiveNet=netId===activeNet;
            const activeChanName2=activeChan[netId];

            // Partition into server tab, channels, DMs
            const allKeys=Object.keys(channels).filter(k=>k.startsWith(netId+"::"));
            const allNames=allKeys.map(k=>k.split("::")[1]);

            const serverTab = allNames.includes(STATUS_CHAN) ? STATUS_CHAN : null;
            const hasUnread = n => (unread[CHAN_KEY(netId,n)]||0)>0;
            const keepWhenFiltered = n => !unreadOnly || hasUnread(n) || (isActiveNet&&n===activeChanName2);
            const sortMode = chanSortMode[netId] || "alpha";
            const sortChannelNames = (names) => {
              if (sortMode === "recent") {
                return [...names].sort((a,b) => {
                  const msgsA = messages[CHAN_KEY(netId,a)] || [];
                  const msgsB = messages[CHAN_KEY(netId,b)] || [];
                  const tA = msgsA.length ? (new Date(msgsA[msgsA.length-1].time||0).getTime()||0) : 0;
                  const tB = msgsB.length ? (new Date(msgsB[msgsB.length-1].time||0).getTime()||0) : 0;
                  return tB - tA;
                });
              }
              if (sortMode === "manual") {
                const order = chanManualOrder[netId] || [];
                return [...names].sort((a,b) => {
                  const ia = order.indexOf(a); const ib = order.indexOf(b);
                  if (ia===-1&&ib===-1) return a.localeCompare(b);
                  if (ia===-1) return 1; if (ib===-1) return -1;
                  return ia - ib;
                });
              }
              return [...names].sort((a,b) => a.localeCompare(b));
            };
            const starredNames = (starred[netId] || []).filter(n => keepWhenFiltered(n)).sort((a,b)=>a.localeCompare(b));
            const starredSet = new Set(starred[netId] || []);
            const chans = sortChannelNames(
              allNames.filter(n=>n!==STATUS_CHAN && isChanName(n) && !starredSet.has(n) && keepWhenFiltered(n))
            );
            const dms = sortChannelNames(
              allNames.filter(n=>n!==STATUS_CHAN && !isChanName(n) && !starredSet.has(n) && keepWhenFiltered(n))
            );

            const chansKey = netId+"::channels";
            const dmsKey   = netId+"::dms";
            const starredKey = netId+"::starred";
            const serverKey = netId+"::server";
            const chansOpen = collapsed[chansKey] !== false; // default open
            const dmsOpen   = collapsed[dmsKey]   !== false;
            const starredOpen = collapsed[starredKey] !== false;
            const serverOpen = collapsed[serverKey] !== false;
            const toggle = key => setCollapsed(c=>({...c,[key]:c[key]===false?true:false}));
            const totalServerUnread = allNames.reduce((sum,n)=>n===STATUS_CHAN?sum:sum+(unread[CHAN_KEY(netId,n)]||0),0);
            const starredUnread = starredNames.reduce((sum,n)=>isMuted(netId,n)?sum:sum+(unread[CHAN_KEY(netId,n)]||0),0);
            const chansUnread   = chans.reduce((sum,n)=>isMuted(netId,n)?sum:sum+(unread[CHAN_KEY(netId,n)]||0),0);
            const dmsUnread     = dms.reduce((sum,n)=>isMuted(netId,n)?sum:sum+(unread[CHAN_KEY(netId,n)]||0),0);

            const goTo = (chan) => {
              if (!channels[CHAN_KEY(netId, chan)]) ensureChan(netId, chan);
              dispatch({type:"SET_ACTIVE_NET",id:netId});
              dispatch({type:"SET_ACTIVE_CHAN",netId,chan});
              dispatch({type:"CLEAR_UNREAD",netId,chan});
              setSidebarOpen(false); // close mobile drawer on channel select
              setTimeout(() => loadChannelHistory(netId, chan), 100); // let messagesRef sync first
            };

            const isDraggingThis = draggingNetId === netId;
            const isDragTarget   = dragOverNetId === netId && draggingNetId !== netId;
            return (
              <div key={netId} style={{marginBottom:6, opacity:isDraggingThis?0.45:1,
                outline: isDragTarget?`2px solid ${T.accent}`:"none", borderRadius:6,
                transition:"opacity 0.1s"}}
                onDragOver={e=>{
                  if (draggingNetId && draggingNetId!==netId) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect="move";
                    setDragOverNetId(netId);
                  }
                }}
                onDragLeave={e=>{
                  if (!e.relatedTarget||!e.currentTarget.contains(e.relatedTarget)) setDragOverNetId(null);
                }}
                onDrop={e=>{
                  e.preventDefault();
                  setDragOverNetId(null);
                  const fromId=draggingNetId;
                  setDraggingNetId(null);
                  if (!fromId||fromId===netId) return;
                  const order=[...networkOrder];
                  const fromIdx=order.indexOf(fromId);
                  const toIdx=order.indexOf(netId);
                  if (fromIdx<0||toIdx<0) return;
                  order.splice(fromIdx,1);
                  order.splice(toIdx,0,fromId);
                  dispatch({type:"NET_REORDER",order});
                }}>
                {/* Network header */}
                <div style={{padding:"5px 10px 3px",display:"flex",alignItems:"center",gap:6,
                  cursor:"pointer",borderRadius:4,margin:"0 4px",
                  background:isActiveNet&&activeChanName2===STATUS_CHAN?T.accentBg2:"transparent"}}
                  onClick={()=>goTo(STATUS_CHAN)}
                  onContextMenu={e=>{e.preventDefault();setCtxMenu({x:e.clientX,y:e.clientY,net});}}
                  onMouseEnter={e=>e.currentTarget.style.background=T.border}
                  onMouseLeave={e=>e.currentTarget.style.background=isActiveNet&&activeChanName2===STATUS_CHAN?T.accentBg2:"transparent"}>
                  <span
                    draggable={true}
                    title="Drag to reorder"
                    onDragStart={e=>{
                      e.stopPropagation();
                      setDraggingNetId(netId);
                      e.dataTransfer.effectAllowed="move";
                      e.dataTransfer.setData("text/plain",netId);
                    }}
                    onDragEnd={()=>{ setDraggingNetId(null); setDragOverNetId(null); }}
                    style={{fontSize:11,color:T.textFaint,cursor:"grab",flexShrink:0,userSelect:"none",
                      lineHeight:1,padding:"1px 1px",letterSpacing:"-1px"}}
                    onMouseEnter={e=>e.currentTarget.style.color=T.textDim}
                    onMouseLeave={e=>e.currentTarget.style.color=T.textFaint}>⠿</span>
                  <span onClick={e=>{e.stopPropagation();toggle(serverKey);}}
                    style={{fontSize:9,color:T.textDim,cursor:"pointer",flexShrink:0,userSelect:"none",
                      display:"inline-block",transform:serverOpen?"rotate(90deg)":"rotate(0deg)",
                      transition:"transform 0.15s",lineHeight:1,padding:"1px 2px"}}
                    onMouseEnter={e=>e.currentTarget.style.color=T.text}
                    onMouseLeave={e=>e.currentTarget.style.color=T.textDim}>▶</span>
                  <StatusDot status={net.status||"disconnected"}/>
                  <span style={{...MONO,fontSize:12,fontWeight:700,color:isActiveNet?T.textBright:T.textDim,
                    flex:1,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",
                    textTransform:"uppercase",letterSpacing:"0.04em"}}>
                    {net.name}
                  </span>
                  {serverOpen?(
                    (unread[CHAN_KEY(netId,STATUS_CHAN)]||0)>0&&!(isActiveNet&&activeChanName2===STATUS_CHAN)&&(
                      <span style={{background:T.accent,color:T.bg,fontSize:11,fontWeight:800,
                        borderRadius:10,padding:"1px 5px",minWidth:17,textAlign:"center",flexShrink:0,
                        fontFamily:"'Inter var','Inter',sans-serif"}}>
                        {unread[CHAN_KEY(netId,STATUS_CHAN)]>99?"99+":unread[CHAN_KEY(netId,STATUS_CHAN)]}
                      </span>
                    )
                  ):(
                    totalServerUnread>0&&(
                      <span style={{background:T.accent,color:T.bg,fontSize:11,fontWeight:800,
                        borderRadius:10,padding:"1px 5px",minWidth:17,textAlign:"center",flexShrink:0,
                        fontFamily:"'Inter var','Inter',sans-serif"}}>
                        {totalServerUnread>99?"99+":totalServerUnread}
                      </span>
                    )
                  )}
                  {net.tls&&(
                    <span title="TLS encrypted" style={{fontSize:11,opacity:0.7,flexShrink:0}}>🔒</span>
                  )}
                  {!net.tls&&net.status==="connected"&&(
                    <span title="Unencrypted connection" style={{fontSize:11,opacity:0.5,flexShrink:0}}>🔓</span>
                  )}
                  {net.status==="connected"&&(
                    <span title="Connected" style={{fontSize:10,color:T.green,flexShrink:0}}>●</span>
                  )}
                  {net.status==="connecting"&&(
                    <span title="Connecting…" style={{fontSize:10,color:T.amber,flexShrink:0}}>●</span>
                  )}
                  {(net.status==="disconnected"||net.status==="error")&&(
                    <span title={net.status==="error"?"Connection error — will retry":"Disconnected"} style={{fontSize:10,color:T.red+"99",flexShrink:0}}>●</span>
                  )}
                  <span title="Settings" onClick={e=>{e.stopPropagation();setNetSettings(net);}}
                    style={{fontSize:16,opacity:0.4,cursor:"pointer",flexShrink:0,lineHeight:1,
                      padding:"1px 2px",borderRadius:3}}
                    onMouseEnter={e=>e.currentTarget.style.opacity="1"}
                    onMouseLeave={e=>e.currentTarget.style.opacity="0.4"}>⚙</span>
                </div>

                {/* Indented content under this network */}
                {serverOpen&&<div style={{borderLeft:`1px solid ${T.borderFaint}`,marginLeft:14,paddingLeft:2}}>

                {/* Starred section */}
                {starredNames.length>0&&(
                  <>
                    <SectionHeader label="Starred" count={starredNames.length}
                      open={starredOpen} onToggle={()=>toggle(starredKey)} compact={compactMode} unread={starredUnread}/>
                    {starredOpen&&starredNames.map(name=>{
                      const isChannel = isChanName(name);
                      const chanLeft = isChannel && channels[CHAN_KEY(netId,name)]?.left;
                      const pres = !isChannel ? presence[netId]?.[name] : undefined;
                      return (
                        <SidebarItem key={name} chanName={name} kind={isChannel?"channel":"dm"}
                          active={isActiveNet&&name===activeChanName2}
                          unread={unread[CHAN_KEY(netId,name)]||0}
                          left={!!chanLeft}
                          muted={isMuted(netId,name)}
                          online={pres==="online"?true:pres==="offline"?false:undefined}
                          compact={compactMode}
                          onClick={()=>goTo(name)}
                          onContextMenu={e=>{
                            e.preventDefault();
                            if (isChannel) setChanCtxMenu({x:e.clientX,y:e.clientY,netId,chan:name,left:!!chanLeft});
                            else setDmCtxMenu({x:e.clientX,y:e.clientY,netId,nick:name});
                          }}/>
                      );
                    })}
                  </>
                )}

                {/* Channels section */}
                {chans.length>0&&(
                  <>
                    <SectionHeader label="Channels" count={chans.length}
                      open={chansOpen} onToggle={()=>toggle(chansKey)} compact={compactMode} unread={chansUnread}/>
                    {chansOpen&&chans.map(chanName=>{
                        const chanLeft = channels[CHAN_KEY(netId,chanName)]?.left;
                        const isManual = sortMode==="manual";
                        const isChanDragging = isManual&&draggingChan?.netId===netId&&draggingChan?.name===chanName;
                        const isChanTarget = isManual&&dragOverChan?.netId===netId&&dragOverChan?.name===chanName&&draggingChan?.name!==chanName;
                        return (
                          <SidebarItem key={chanName} chanName={chanName} kind="channel"
                            active={isActiveNet&&chanName===activeChanName2}
                            unread={unread[CHAN_KEY(netId,chanName)]||0}
                            left={!!chanLeft}
                            muted={isMuted(netId,chanName)}
                            compact={compactMode}
                            showDragHandle={isManual}
                            isDragging={isChanDragging}
                            isDragTarget={isChanTarget}
                            onClick={()=>goTo(chanName)}
                            onContextMenu={e=>{e.preventDefault();setChanCtxMenu({x:e.clientX,y:e.clientY,netId,chan:chanName,left:!!chanLeft});}}
                            onDragStart={e=>{e.stopPropagation();setDraggingChan({netId,name:chanName});e.dataTransfer.effectAllowed="move";e.dataTransfer.setData("text/plain",chanName);}}
                            onDragEnd={()=>{setDraggingChan(null);setDragOverChan(null);}}
                            onDragOver={e=>{e.preventDefault();e.stopPropagation();e.dataTransfer.dropEffect="move";setDragOverChan({netId,name:chanName});}}
                            onDrop={e=>{
                              e.preventDefault();e.stopPropagation();
                              const src=draggingChan?.name;
                              setDraggingChan(null);setDragOverChan(null);
                              if (!src||src===chanName) return;
                              setChanManualOrder(prev=>{
                                const allN=Object.keys(channels).filter(k=>k.startsWith(netId+"::")).map(k=>k.split("::")[1]).filter(n=>n!==STATUS_CHAN);
                                const base=prev[netId]||[...allN].sort((a,b)=>a.localeCompare(b));
                                const order=[...base];
                                allN.forEach(n=>{if(!order.includes(n))order.push(n);});
                                const fi=order.indexOf(src),ti=order.indexOf(chanName);
                                if(fi<0||ti<0) return prev;
                                order.splice(fi,1);order.splice(ti,0,src);
                                return {...prev,[netId]:order};
                              });
                            }}/>
                        );
                      })}
                  </>
                )}

                {/* DMs section */}
                {dms.length>0&&(
                  <>
                    <SectionHeader label="Messages" count={dms.length}
                      open={dmsOpen} onToggle={()=>toggle(dmsKey)} compact={compactMode} unread={dmsUnread}/>
                    {dmsOpen&&dms.map(chanName=>{
                      const pres=presence[netId]?.[chanName];
                      const isManual = sortMode==="manual";
                      const isDmDragging = isManual&&draggingChan?.netId===netId&&draggingChan?.name===chanName;
                      const isDmTarget = isManual&&dragOverChan?.netId===netId&&dragOverChan?.name===chanName&&draggingChan?.name!==chanName;
                      return (
                        <SidebarItem key={chanName} chanName={chanName} kind="dm"
                          active={isActiveNet&&chanName===activeChanName2}
                          unread={unread[CHAN_KEY(netId,chanName)]||0}
                          muted={isMuted(netId,chanName)}
                          online={pres==="online"?true:pres==="offline"?false:undefined}
                          compact={compactMode}
                          showDragHandle={isManual}
                          isDragging={isDmDragging}
                          isDragTarget={isDmTarget}
                          onClick={()=>goTo(chanName)}
                          onContextMenu={e=>{e.preventDefault();setDmCtxMenu({x:e.clientX,y:e.clientY,netId,nick:chanName});}}
                          onDragStart={e=>{e.stopPropagation();setDraggingChan({netId,name:chanName});e.dataTransfer.effectAllowed="move";e.dataTransfer.setData("text/plain",chanName);}}
                          onDragEnd={()=>{setDraggingChan(null);setDragOverChan(null);}}
                          onDragOver={e=>{e.preventDefault();e.stopPropagation();e.dataTransfer.dropEffect="move";setDragOverChan({netId,name:chanName});}}
                          onDrop={e=>{
                            e.preventDefault();e.stopPropagation();
                            const src=draggingChan?.name;
                            setDraggingChan(null);setDragOverChan(null);
                            if (!src||src===chanName) return;
                            setChanManualOrder(prev=>{
                              const allN=Object.keys(channels).filter(k=>k.startsWith(netId+"::")).map(k=>k.split("::")[1]).filter(n=>n!==STATUS_CHAN);
                              const base=prev[netId]||[...allN].sort((a,b)=>a.localeCompare(b));
                              const order=[...base];
                              allN.forEach(n=>{if(!order.includes(n))order.push(n);});
                              const fi=order.indexOf(src),ti=order.indexOf(chanName);
                              if(fi<0||ti<0) return prev;
                              order.splice(fi,1);order.splice(ti,0,src);
                              return {...prev,[netId]:order};
                            });
                          }}/>
                      );
                    })}
                  </>
                )}

                {/* Join channel */}
                {net.status==="connected"&&(
                  <div style={{...MONO,padding:"3px 10px 3px 24px",fontSize:13,
                    color:T.textDim,cursor:"pointer",marginTop:2}}
                    onClick={()=>{
                      const ch=prompt("Channel to join:");
                      if (!ch) return;
                      connections.current[netId]?.send(`JOIN ${isChanName(ch)?ch:"#"+ch}`);
                    }}
                    onMouseEnter={e=>e.currentTarget.style.color=T.accent}
                    onMouseLeave={e=>e.currentTarget.style.color=T.textDim}>
                    + join channel
                  </div>
                )}

                </div>}{/* end indent wrapper */}
              </div>
            );
          })}
        </div>

        {/* User footer */}
        <div style={{padding:"9px 12px",borderTop:`1px solid ${T.borderFaint}`,flexShrink:0}}>
          <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:me?.role==="admin"?7:0}}>
            <div style={{cursor:"pointer",flexShrink:0}} onClick={()=>{ setSettingsInitTab("profile"); setShowLogs(true); }}
              title="Edit profile">
              <Avatar nick={me?.username||"?"} size={28}/>
            </div>
            <div style={{flex:1,overflow:"hidden",cursor:"pointer"}} onClick={()=>{ setSettingsInitTab("profile"); setShowLogs(true); }}>
              <div style={{...MONO,fontSize:14,fontWeight:600,color:T.text,
                overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                {me?.display_name||me?.username||""}
              </div>
              {currentNick&&currentNick!==me?.username&&(
                <div style={{fontSize:12,color:T.textFaint,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                  IRC: {currentNick}
                </div>
              )}
            </div>
            <button onClick={onLogout} title="Sign out"
              style={{background:"transparent",border:"none",color:T.textFaint,fontSize:15,
                cursor:"pointer",padding:"2px 4px",flexShrink:0}}
              onMouseEnter={e=>e.currentTarget.style.color=T.red}
              onMouseLeave={e=>e.currentTarget.style.color=T.textFaint}>⏏</button>
          </div>
          {me?.role==="admin"&&(
            <button onClick={onAdmin}
              style={{...MONO,width:"100%",background:T.amberBg,border:`1px solid ${T.amberBorder}`,
                borderRadius:5,color:T.amber+"88",fontSize:12,padding:"5px 8px",cursor:"pointer",
                textAlign:"left"}}
              onMouseEnter={e=>{e.currentTarget.style.background=T.amberBg;e.currentTarget.style.color=T.amber;}}
              onMouseLeave={e=>{e.currentTarget.style.background=T.amberBg;e.currentTarget.style.color=T.amber+"88";}}>
              ⚙ Admin Panel
            </button>
          )}
          <button onClick={()=>{ setSettingsInitTab("browse"); setShowLogs(true); }}
            style={{...MONO,width:"100%",background:"transparent",
              border:`1px solid ${T.borderFaint}`,marginTop:me?.role==="admin"?5:0,
              borderRadius:5,color:T.textFaint,fontSize:12,padding:"5px 8px",cursor:"pointer",
              textAlign:"left"}}
            onMouseEnter={e=>{e.currentTarget.style.borderColor=T.border;e.currentTarget.style.color=T.text;}}
            onMouseLeave={e=>{e.currentTarget.style.borderColor=T.borderFaint;e.currentTarget.style.color=T.textFaint;}}>
            ⚙ Settings
          </button>
        </div>
      </div>}

      {!isMobile&&showLeftSidebar&&<div
        onMouseDown={e=>{e.preventDefault();document.body.style.cursor="col-resize";resizeDragRef.current={side:"left",startX:e.clientX,startWidth:leftWidth};}}
        style={{width:4,flexShrink:0,cursor:"col-resize",background:"transparent",alignSelf:"stretch",zIndex:5}}
        onMouseEnter={e=>e.currentTarget.style.background=T.border}
        onMouseLeave={e=>e.currentTarget.style.background="transparent"}
      />}

      {/* ── Main area ── */}
      <div style={{flex:1,display:"flex",flexDirection:"column",overflow:"hidden",minWidth:0}}>


        {/* Header */}
        <div style={{padding:"10px 18px",borderBottom:`1px solid ${T.borderFaint}`,background:T.bgSide,
          display:"flex",alignItems:"center",gap:12,flexShrink:0,minHeight:46}}>

          {isMobile&&(
            <button onClick={()=>setSidebarOpen(true)}
              style={{background:"transparent",border:"none",color:T.textDim,
                fontSize:21,cursor:"pointer",padding:"2px 6px",lineHeight:1,flexShrink:0}}>
              ☰
            </button>
          )}
          {!isMobile&&(
            <button onClick={()=>setShowLeftSidebar(s=>!s)}
              style={{background:showLeftSidebar?T.accentBg3:"transparent",border:`1px solid ${T.borderFaint}`,
                borderRadius:4,color:T.textDim,fontSize:16,cursor:"pointer",
                padding:"2px 8px",lineHeight:1,flexShrink:0}}>
              ☰
            </button>
          )}

          {activeChanName?(
            <>
              <span style={{...MONO,fontSize:16,fontWeight:700,color:T.textBright,flexShrink:0}}>
                {isStatusChan?`⚡ ${activeNetObj?.name||"server"}`:activeChanName.startsWith("#")?`#${activeChanName.replace(/^#/,"")}`:activeChanName}
              </span>
              {activeTopic&&!isStatusChan&&(
                <span style={{fontSize:14,color:T.textFaint,flex:1,overflow:"hidden",
                  textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{activeTopic}</span>
              )}
              <div style={{display:"flex",gap:6,marginLeft:"auto",flexShrink:0,alignItems:"center"}}>
                {isConnected&&(
                  <span style={{...MONO,fontSize:12,color:T.green,background:T.greenBg,
                    border:`1px solid ${T.greenBorder}`,borderRadius:4,padding:"2px 7px"}}>
                    ● {activeNetObj?.name}
                  </span>
                )}
                {!isStatusChan&&(
                  <button onClick={()=>isMobile?setShowUsersMobile(s=>!s):setShowUsers(s=>!s)}
                    style={{...MONO,background:(isMobile?showUsersMobile:showUsers)?T.accentBg3:"transparent",
                      border:`1px solid ${T.borderFaint}`,borderRadius:4,padding:"3px 9px",
                      fontSize:13,color:T.accent,cursor:"pointer"}}>
                    {Object.keys(activeMembers).length} users
                  </button>
                )}
              </div>
            </>
          ):(
            <span style={{...MONO,fontSize:14,color:T.textFaint}}>
              {networkOrder.length===0?"Add a network to get started":"Select a channel or /join #channel"}
            </span>
          )}
        </div>

        {/* Messages + member list */}
        <div style={{flex:1,display:"flex",overflow:"hidden",position:"relative"}}>
          <div ref={msgsRef} style={{flex:1,overflowY:"auto",padding:"8px 0"}}>
            {activeMsgs.length===0&&activeChanName&&(
              <div style={{...MONO,padding:"32px 58px",color:T.textFaint,fontSize:14}}>
                {isStatusChan?"Waiting for server messages…":
                 loadingChans[activeMsgKey]?"Loading history…":
                 `No messages yet in ${activeChanName}`}
              </div>
            )}
            {(()=>{
              // Inject day separator markers between messages that span midnight.
              const msgsWithDays=[];
              let lastDay="";
              for (const m of activeMsgs) {
                if (m.time) {
                  const d=new Date(m.time);
                  const day=d.toLocaleDateString(undefined,{weekday:"long",month:"long",day:"numeric",year:"numeric"});
                  if (day!==lastDay) {
                    msgsWithDays.push({type:"__daysep__",text:day,time:m.time});
                    lastDay=day;
                  }
                }
                msgsWithDays.push(m);
              }

              // Group consecutive membership events (join/part/quit/kick) into collapsible blocks.
              // All other messages render normally via MsgRow.
              const rows=[];
              let i=0;
              const msgs=msgsWithDays;
              while(i<msgs.length){
                const msg=msgs[i];
                if(msg.type==="__daysep__"){
                  rows.push(
                    <DaySeparator key={`day-${msg.time}`} label={msg.text}/>
                  );
                  i++;
                } else if(msg.type==="system"&&msg.subtype==="membership"){
                  // Collect run of consecutive membership events (skip day seps)
                  const group=[msg];
                  let j=i+1;
                  while(j<msgs.length&&
                    msgs[j].type==="system"&&
                    msgs[j].subtype==="membership"){
                    group.push(msgs[j]);
                    j++;
                  }
                  rows.push(<MembershipGroup key={`mg-${i}`} msgs={group}/>);
                  i=j;
                } else {
                  const prev=i>0?msgs[i-1]:null;
                  rows.push(
                    <MsgRow key={msg.id||i} msg={msg} prev={prev} myNick={currentNick}
                      onNickClick={(nick,e)=>{if(nick!==currentNick)setMsgNickMenu({x:e.clientX,y:e.clientY,netId:activeNet,nick});}}
                      onImgLoad={onMediaLoad}/>
                  );
                  i++;
                }
              }
              return rows;
            })()}
            <div ref={bottomRef}/>
          </div>

          {/* New messages badge — floats over message panel when scrolled up */}
          {newMsgCount > 0 && (
            <div onClick={()=>scrollToBottom(true)}
              style={{position:"absolute",bottom:12,left:"50%",transform:"translateX(-50%)",
                zIndex:20,cursor:"pointer",
                background:T.accent,color:"#fff",
                borderRadius:20,padding:"5px 16px",
                fontSize:14,fontFamily:"'Inter var','Inter',sans-serif",fontWeight:600,
                boxShadow:"0 2px 8px rgba(0,0,0,0.3)",
                display:"flex",alignItems:"center",gap:6,userSelect:"none",
                whiteSpace:"nowrap"}}>
              ↓ {newMsgCount} new message{newMsgCount===1?"":"s"}
            </div>
          )}

          {!isMobile&&!isStatusChan&&activeChanName&&showUsers&&<div
            onMouseDown={e=>{e.preventDefault();document.body.style.cursor="col-resize";resizeDragRef.current={side:"right",startX:e.clientX,startWidth:rightWidth};}}
            style={{width:4,flexShrink:0,cursor:"col-resize",background:"transparent",alignSelf:"stretch",zIndex:5}}
            onMouseEnter={e=>e.currentTarget.style.background=T.borderFaint}
            onMouseLeave={e=>e.currentTarget.style.background="transparent"}
          />}

          {!isStatusChan&&activeChanName&&(isMobile?showUsersMobile:showUsers)&&(
            <div style={isMobile?{
                position:"absolute",top:0,right:0,bottom:0,width:200,zIndex:50,
                background:T.bgSide,borderLeft:`1px solid ${T.borderFaint}`,
                overflowY:"auto",boxShadow:"-4px 0 12px #00000040"
              }:{
                width:rightWidth,flexShrink:0,borderLeft:`1px solid ${T.borderFaint}`,
                background:T.bgSide,overflowY:"auto"
              }}>
              {[
                ["Owners",   owners,  "#f7d07e"],
                ["Admins",   admins,  "#f7a07e"],
                ["Operators",ops,     T.amber||"#f7c07e"],
                ["Half-ops", halfop,  "#a0f77e"],
                ["Voiced",   voiced,  "#7eb8f7"],
                ["Members",  normal,  T.textFaint],
              ].map(([lbl, list, color]) =>
                list.length===0 ? null : (
                  <div key={lbl}>
                    <div style={{...MONO,padding:"9px 10px 4px",fontSize:11,
                      color:T.textDim,fontWeight:700,textTransform:"uppercase",letterSpacing:"0.08em"}}>
                      {lbl} — {list.length}
                    </div>
                    {list.map(([nick,pfx])=>(
                      <div key={nick} style={{display:"flex",alignItems:"center",gap:7,
                        padding:"4px 10px",borderRadius:3,margin:"1px 4px",cursor:"pointer"}}
                        onClick={e=>setUserMenu({nick,pfx,x:e.clientX,y:e.clientY,chan:activeChanName,netId:activeNet})}
                        onMouseEnter={e=>e.currentTarget.style.background=T.border}
                        onMouseLeave={e=>e.currentTarget.style.background="transparent"}>
                        <Avatar nick={nick} size={22}/>
                        <span style={{fontSize:14,color:T.textDim,flex:1,overflow:"hidden",
                          textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{nick}</span>
                        {pfx&&<span style={{...MONO,fontSize:12,fontWeight:700,
                          color,opacity:0.85}}>{pfx}</span>}
                      </div>
                    ))}
                  </div>
                )
              )}
            </div>
          )}
        </div>

        {activeChanName&&(
          <InputBar
            onSend={handleSend}
            onPhotoUpload={!isStatusChan ? handlePhotoUpload : undefined}
            onCodeUpload={!isStatusChan ? handleCodeUpload : undefined}
            label={isStatusChan?activeNetObj?.name||"server":activeChanName}
            nick={currentNick||"…"}
            disabled={!isConnected&&!isStatusChan}
          />
        )}
        {!activeChanName&&networkOrder.length>0&&(
          <div style={{...MONO,padding:"13px 18px",borderTop:`1px solid ${T.borderFaint}`,
            fontSize:14,color:T.textFaint}}>
            Type /join #channel to get started
          </div>
        )}
      </div>
    </div>
    </ThemeCtx.Provider>
  );
}
