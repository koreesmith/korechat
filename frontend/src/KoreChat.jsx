import React, { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { MsgActionsContext } from "./components/msgActions.js";
import { SavedPanel } from "./components/SavedPanel.jsx";
import { findSaved, loadSaved, saveMessage, unsave } from "./saved.js";
import { ThreadPanel } from "./components/ThreadPanel.jsx";
import { indexReplies, quoteText } from "./threads.js";
import { addReaction, loadReactions, mine, reactionLine, reactionsFor, removeReaction } from "./reactions.js";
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
import { CtxItem, SidebarItem } from "./components/SidebarParts.jsx";
import { Sidebar } from "./components/Sidebar.jsx";
import { mentionsNick } from "./mentions.js";
import { MSG_SIZES, MsgSizeCtx } from "./prefs.js";
import { DaySeparator, MembershipGroup, MsgRow } from "./components/Messages.jsx";
import { InputBar } from "./components/InputBar.jsx";
import { SearchPanel } from "./components/SearchPanel.jsx";
import { ProfileCard } from "./components/ProfileCard.jsx";
import { startProfile } from "./profiles.js";
import { planUnread, unreadSummary } from "./unread.js";
import { loadServerHistory as loadServerHistoryImpl, loadChannelHistory as loadChannelHistoryImpl } from "./chatHistory.js";
import { queueNickCheck } from "./nickCheck.js";
import { loadOlderHistory as loadOlderHistoryImpl, loadNewerHistory as loadNewerHistoryImpl, jumpToMessage as jumpToMessageImpl, jumpToLatest as jumpToLatestImpl } from "./chatHistory.js";
import { handleIrcLine as handleIrcLineImpl } from "./ircHandler.js";
import { handleSendText as handleSendTextImpl } from "./sendHandler.js";
import { reactionNotice } from "./capsReport.js";
import { loadRemotePrefs, parseOpenParam, saveRemotePrefs, syncPush } from "./push.js";
import { useAppHeight, useMenuSwipe } from "./useTouch.js";
import { handleCodeUpload as handleCodeUploadImpl, handlePhotoUpload as handlePhotoUploadImpl } from "./uploads.js";
import { ContextMenus } from "./components/ContextMenus.jsx";
import { NotifyDialog } from "./components/NotifyDialog.jsx";
import { AwayDigest } from "./components/AwayDigest.jsx";
import { awayFor, awayHours, wasAway } from "./digest.js";
import { ChatHeader } from "./components/ChatHeader.jsx";
import { MessageList } from "./components/MessageList.jsx";
import { MemberList } from "./components/MemberList.jsx";

const EMPTY_CAPS = [];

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
  const isMutedRef = React.useRef(isMuted);
  isMutedRef.current = isMuted;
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
  const [msgSize, setMsgSize] = useState(() => {
    const v = localStorage.getItem("kc_msg_size");
    return v in MSG_SIZES ? v : "medium";
  });
  React.useEffect(() => { localStorage.setItem("kc_msg_size", msgSize); }, [msgSize]);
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
  const [profileCard,  setProfileCard]  = useState(null); // {netId, nick, role}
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
  const [settingsInitTab, setSettingsInitTab] = useState("profile");

  const [notifyFor, setNotifyFor] = useState(null);     // the Notifications screen: a window or a network
  const [ctxMenu, setCtxMenu] = useState(null);     // {x,y,net} network right-click
const [chanCtxMenu, setChanCtxMenu] = useState(null); // {x,y,netId,chan,left} channel right-click
const [dmCtxMenu, setDmCtxMenu] = useState(null);     // {x,y,netId,nick} DM right-click
const [msgNickMenu, setMsgNickMenu] = useState(null); // {x,y,netId,nick} nick click in messages
  const [showQuickSwitch, setShowQuickSwitch] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false); // mobile drawer
  useAppHeight();
  useMenuSwipe(isMobile, sidebarOpen, setSidebarOpen);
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
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === "F" || e.key === "f")) {
        e.preventDefault();
        setSearchPreset("");
        setShowSearch(s => !s);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === "M" || e.key === "m")) {
        e.preventDefault();
        setSearchPreset("mentions");
        setShowSearch(true);
        return;
      }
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
  const capsRef      = useRef({ caps:{}, offered:{} }); // always-current mirror of what the servers offered and granted
  const reactWarned  = useRef({});                      // networks already told that reactions are not being sent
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

  const { networks, networkOrder, channels, messages, unread, mentions,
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

  const MONO = { fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif" };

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

  // Ask the server whether a nick is online. The answer (303) is handled in
  // ircHandler and tells the user in that window if they are not.
  const isonRef = useRef({});
  const checkNick = useCallback((netId, nick) => {
    const conn = connections.current[netId];
    if (!conn?.ready) return;
    queueNickCheck(isonRef.current, netId, nick);
    conn.send(`ISON ${nick}`);
  }, []);

  // Open a conversation with a nick from a menu: show the window with its
  // history, and say so in it if the nick is not online.
  const openQuery = (netId, nick) => {
    ensureChan(netId, nick);
    dispatch({ type:"SET_ACTIVE_NET", id:netId });
    dispatch({ type:"SET_ACTIVE_CHAN", netId, chan:nick });
    loadChannelHistory(netId, nick);
    checkNick(netId, nick);
  };

  // The server decides about push notifications while the page is closed, so
  // it keeps a copy of the notification settings and muted windows.
  useEffect(() => {
    const t = setTimeout(() => { syncPush(notifPrefs, muted, localStorage.getItem("kc_push_text") === "1"); }, 1000);
    return () => clearTimeout(t);
  }, [notifPrefs, muted]);

  // The settings live on the server too, so they follow the person between
  // devices. On start the server's copy wins; a person who has none yet
  // uploads what this browser has. Saving waits until that first look is done
  // so defaults never replace the saved ones.
  const remotePrefsReady = React.useRef(false);
  useEffect(() => {
    let live = true;
    loadRemotePrefs().then(r => {
      if (!live) return;
      remotePrefsReady.current = true;
      if (r?.found && r.prefs) {
        const { muted: _m, tz: _t, ...mine } = r.prefs;
        const next = { ...notifPrefsRef.current, ...mine };
        setNotifPrefs(next);
        notifPrefsRef.current = next;
        localStorage.setItem("kc_notif_prefs", JSON.stringify(next));
      } else if (r && Object.keys(notifPrefsRef.current || {}).length) {
        saveRemotePrefs(notifPrefsRef.current, mutedRef.current);
      }
    });
    return () => { live = false; };
  }, []);
  const mutedRef = React.useRef(muted);
  mutedRef.current = muted;
  useEffect(() => {
    if (!remotePrefsReady.current) return;
    const t = setTimeout(() => { saveRemotePrefs(notifPrefs, muted); }, 800);
    return () => clearTimeout(t);
  }, [notifPrefs, muted]);

  // ── away digest ────────────────────────────────────────────────────────────
  // After a quiet stretch (this device not open for a few hours, or /away
  // cleared) a summary of what was missed is offered. The numbers come from the
  // bouncer's read markers, so what another device has read is not listed.
  const [digest, setDigest] = useState(null);     // { places, total }
  const [digestAway, setDigestAway] = useState("");
  const [digestAll, setDigestAll] = useState(false);
  const loadDigest = useCallback(async (all, awayText) => {
    const d = await API.getDigest(all);
    if (!d || !d.enabled || !d.places?.length) { if (!all) setDigest(null); return; }
    setDigest(d);
    setDigestAll(!!all);
    if (awayText !== undefined) setDigestAway(awayText);
  }, []);
  useEffect(() => {
    const check = () => {
      const now = Date.now();
      const seen = Number(localStorage.getItem("kc_last_seen")) || 0;
      const hours = awayHours(localStorage.getItem("kc_away_hours"));
      if (wasAway(seen, now, hours)) setTimeout(() => loadDigest(false, awayFor(seen, now)), 1500);
      localStorage.setItem("kc_last_seen", String(now));
    };
    check();
    const beat = () => { if (document.visibilityState === "visible") localStorage.setItem("kc_last_seen", String(Date.now())); };
    const onVis = () => { if (document.visibilityState === "visible") check(); else beat(); };
    const t = setInterval(beat, 60000);
    document.addEventListener("visibilitychange", onVis);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", onVis); };
  }, [loadDigest]);
  useEffect(() => {
    let since = 0;
    const onAway = e => {
      if (e.detail.on) { since = Date.now(); return; }
      if (since && Date.now() - since >= 5 * 60000 && awayHours(localStorage.getItem("kc_away_hours")) !== 0) loadDigest(false, awayFor(since, Date.now()));
      since = 0;
    };
    window.addEventListener("kc-away", onAway);
    return () => window.removeEventListener("kc-away", onAway);
  }, [loadDigest]);
  const windowName = (netId, name) => {
    const hit = Object.keys(channelsRef.current).map(k => k.split("::")).find(([n, w]) => n === netId && w.toLowerCase() === String(name).toLowerCase());
    return hit ? hit[1] : name;
  };
  const dropPlace = p => setDigest(d => {
    if (!d) return d;
    const places = d.places.filter(x => !(x.network_id === p.network_id && x.target === p.target));
    return places.length ? { ...d, places, total: Math.max(0, d.total - 1) } : null;
  });
  const openDigestPlace = p => {
    goToResult({ network_id: p.network_id, channel: windowName(p.network_id, p.name), cursor: p.first_cursor });
    dropPlace(p);
    if (isMobile) { setDigest(null); setSidebarOpen(false); }
  };
  const markDigestPlaceRead = p => {
    API.setReadMarker(p.network_id, p.name, new Date().toISOString());
    dispatch({ type: "CLEAR_UNREAD", netId: p.network_id, chan: windowName(p.network_id, p.name) });
    dropPlace(p);
  };

  // Clicking a push notification opens the window it is about, in this page if
  // it is open, or in a new one (?open=) that was started by the click.
  const openFromPush = useCallback((netId, win) => {
    if (!netId || !win || !networksRef.current[netId]) return false;
    ensureChan(netId, win);
    dispatch({ type:"SET_ACTIVE_NET", id:netId });
    dispatch({ type:"SET_ACTIVE_CHAN", netId, chan:win });
    return true;
  }, [ensureChan]);
  const pendingOpen = useRef(typeof location !== "undefined" ? parseOpenParam(location.search) : null);
  useEffect(() => {
    if (!navigator.serviceWorker) return;
    const onMsg = e => { if (e.data?.type === "kc-open") openFromPush(e.data.net, e.data.window); };
    navigator.serviceWorker.addEventListener("message", onMsg);
    return () => navigator.serviceWorker.removeEventListener("message", onMsg);
  }, [openFromPush]);
  useEffect(() => {
    const p = pendingOpen.current;
    if (p && openFromPush(p.net, p.window)) {
      pendingOpen.current = null;
      history.replaceState(null, "", location.pathname);
    }
  }, [state.networks, openFromPush]);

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
  // How far back each window has been loaded (cursor into the server's log).
  const historyPagesRef = useRef({});
  const [loadingOlder, setLoadingOlder] = useState({});
  const [loadingNewer, setLoadingNewer] = useState({});
  const loadNewerHistory = useCallback((netId, chan) =>
    loadNewerHistoryImpl({ historyPagesRef, setLoadingNewer, dispatch }, netId, chan), []);
  const jumpToLatest = useCallback((netId, chan) =>
    jumpToLatestImpl({ historyPagesRef, dispatch }, netId, chan), []);
  const jumpToMessage = useCallback((netId, chan, where) =>
    jumpToMessageImpl({ historyPagesRef, ensureChan, dispatch }, netId, chan, where), [ensureChan]);
  const loadOlderHistory = useCallback((netId, chan) =>
    loadOlderHistoryImpl({ historyPagesRef, setLoadingOlder, ensureChan, dispatch, messagesRef }, netId, chan),
    [ensureChan]);

  const loadChannelHistory = useCallback((...a) => loadChannelHistoryImpl({ loadedHistoryRef, historyPagesRef, setLoadingChans, messagesRef, ensureChan, dispatch, connections }, ...a), [ensureChan, setLoadingChans]); // eslint-disable-line react-hooks/exhaustive-deps

  // loadServerHistory loads server-level log entries (channel="") for the
  // STATUS_CHAN — things like NickServ notices, server NOTICEs addressed
  // to the user nick, etc. Uses the server_only=true API filter.
  const loadServerHistory = useCallback((...a) => loadServerHistoryImpl({ loadedHistoryRef, historyPagesRef, messagesRef, ensureChan, dispatch }, ...a), [ensureChan]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── IRC line handler ────────────────────────────────────────────────────────
  // Uses refs so it never needs to be recreated when state changes
  const handleLine = useCallback((...a) => handleIrcLineImpl({ isonRef, addSys, myNickRef, networksRef, channelsRef, dispatch, ensureChan, monitorUnsupportedRef, connections, motdBufRef, batchBufRef, defaultChansRef, replayDoneRef, loadChannelHistory, namesBufRef, loadServerHistory, notifPrefsRef, whoisBufRef, isMutedRef }, ...a), [addSys, ensureChan]); // stable, reads live data via refs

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

  // ── Search results: open a conversation at a message ───────────────────────
  const [showSearch, setShowSearch] = useState(false);
  const [searchPreset, setSearchPreset] = useState("");
  const [highlightId, setHighlightId] = useState("");
  const suppressBadgeRef = useRef(false);
  const goToResult = useCallback(async (e) => {
    const netId = e.network_id;
    // Windows are named as the server first showed them; match ignoring case.
    const want = (e.channel || e.target || STATUS_CHAN);
    const known = Object.keys(channelsRef.current).map(k => k.split("::")).find(([n, name]) => n === netId && name.toLowerCase() === want.toLowerCase());
    const chan = known ? known[1] : want;
    setShowSearch(false);
    ensureChan(netId, chan);
    dispatch({ type:"SET_ACTIVE_NET", id:netId });
    dispatch({ type:"SET_ACTIVE_CHAN", netId, chan });
    suppressBadgeRef.current = true;
    const id = await jumpToMessage(netId, chan, { cursor: e.cursor, msgid: e.msgid });
    shouldPinBottomRef.current = false;
    isAtBottomRef.current = false;
    setHighlightId(id);
    if (id) setTimeout(() => setHighlightId(h => (h === id ? "" : h)), 4000);
  }, [ensureChan, jumpToMessage]);
  // Bring the chosen message into view once it is on screen.
  useEffect(() => {
    if (!highlightId) return;
    const el = msgsRef.current?.querySelector(`[data-mid="${CSS.escape(highlightId)}"]`);
    if (el) el.scrollIntoView({ block:"center" });
  }, [highlightId, activeMsgs.length]); // eslint-disable-line react-hooks/exhaustive-deps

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
    if (suppressBadgeRef.current) { suppressBadgeRef.current = false; return; } // a jump replaced the window
    if (isAtBottomRef.current) {
      scrollToBottom();
    } else {
      setNewMsgCount(n => n + added);
    }
  }, [activeMsgs.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Scrolling up loads older history. The scroll position is held so the
  // message being read stays where it is when the page is added above it.
  const restoreScrollRef = useRef(null);
  const detachedRef = useRef(false);
  detachedRef.current = !!state.detached[activeMsgKey];
  const activeMsgsRef = useRef([]);
  activeMsgsRef.current = activeMsgs; // what is on screen, ignored nicks removed
  const requestOlder = useCallback(() => {
    const el = msgsRef.current;
    if (!el || !activeNet || !activeChanName) return;
    const st = historyPagesRef.current[CHAN_KEY(activeNet, activeChanName)];
    if (!st || !st.hasOlder || st.loading) return;
    const key = CHAN_KEY(activeNet, activeChanName);
    restoreScrollRef.current = { key, h: el.scrollHeight, t: el.scrollTop, len: activeMsgsRef.current.length, last: activeMsgsRef.current.at(-1)?.id };
    loadOlderHistory(activeNet, activeChanName).then(n => { if (!n) restoreScrollRef.current = null; });
  }, [activeNet, activeChanName, loadOlderHistory]);
  useLayoutEffect(() => {
    const r = restoreScrollRef.current, el = msgsRef.current;
    // Only a prepend: more messages, same newest message. A live message
    // arriving meanwhile changes the newest one, and is left alone.
    if (!r || !el || r.key !== activeMsgKey || activeMsgs.length <= r.len || activeMsgs.at(-1)?.id !== r.last) return;
    el.scrollTop = r.t + (el.scrollHeight - r.h);
    restoreScrollRef.current = null;
  }, [activeMsgs.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // A window too short to scroll never fires a scroll event, so fill it.
  useEffect(() => {
    const el = msgsRef.current;
    if (el && el.scrollHeight <= el.clientHeight + 50) requestOlder();
  }, [activeMsgs.length, activeMsgKey, loadingOlder]); // eslint-disable-line react-hooks/exhaustive-deps

  // Track whether user is scrolled to the bottom
  useEffect(() => {
    const el = msgsRef.current;
    if (!el) return;
    const onScroll = () => {
      if (el.scrollTop < 300) requestOlder();
      if (detachedRef.current && el.scrollHeight - el.scrollTop - el.clientHeight < 400) loadNewerHistory(activeNet, activeChanName);
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
      isAtBottomRef.current = atBottom;
      if (atBottom) setNewMsgCount(0);
      // If user scrolls up, cancel pin-to-bottom mode
      if (!atBottom) shouldPinBottomRef.current = false;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [activeNet, activeChanName, requestOlder, loadNewerHistory]); // re-attach when channel changes
  // ── read markers ───────────────────────────────────────────────────────────
  // The bouncer keeps how far each window has been read, so unread counts
  // survive a refresh and agree between devices.
  const firstUnreadRef = useRef({});   // window key -> cursor of the first unread line
  const [unreadBanner, setUnreadBanner] = useState(null); // {key, cursor, count, since}
  const markTimers = useRef({});
  const channelsKeysRef = useRef([]);
  channelsKeysRef.current = Object.keys(channels);
  // Counts of windows that are not on screen. Clicking a window clears its count
  // in the same step that opens it, so the count is read from here instead.
  const unreadRef = useRef({});
  for (const k of Object.keys(unread)) if (k !== activeMsgKey) unreadRef.current[k] = unread[k];

  const refreshUnreadNow = useCallback(async () => {
    const res = await API.getUnread();
    if (!res || !res.enabled) return; // logging is off: keep the page's own counts
    const plan = planUnread(res.windows, channelsKeysRef.current, isChanName);
    plan.create.forEach(w => ensureChan(w.netId, w.name));
    firstUnreadRef.current = plan.first;
    dispatch({ type:"SET_UNREAD", counts:plan.counts, mentions:plan.mentions });
  }, [ensureChan]);
  const refreshTimer = useRef(null);
  const refreshUnread = useCallback(() => {
    clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(refreshUnreadNow, 400);
  }, [refreshUnreadNow]);

  // Save how far a window has been read, a moment after the last change.
  const saveMarker = useCallback((netId, chan, soon) => {
    if (!netId || !chan || chan === STATUS_CHAN) return;
    const key = CHAN_KEY(netId, chan);
    clearTimeout(markTimers.current[key]);
    markTimers.current[key] = setTimeout(() => {
      const list = activeMsgsRef.current;
      const when = (netId === activeNet && chan === activeChanName && list.length ? list[list.length-1].time : "") || new Date().toISOString();
      API.setReadMarker(netId, chan, when);
    }, soon ? 0 : 1200);
  }, [activeNet, activeChanName]);

  // Opening a window: remember where the unread part starts for the banner,
  // then mark it read.
  useEffect(() => {
    if (!activeNet || !activeChanName) { setUnreadBanner(null); return; }
    const key = CHAN_KEY(activeNet, activeChanName);
    const n = unreadRef.current[key] || 0;
    const cursor = firstUnreadRef.current[key];
    delete unreadRef.current[key];
    delete firstUnreadRef.current[key];
    setUnreadBanner(n > 0 && cursor ? { key, cursor, count:n, since:"" } : null);
    dispatch({ type:"CLEAR_UNREAD", netId:activeNet, chan:activeChanName });
    saveMarker(activeNet, activeChanName, false);
  }, [activeNet, activeChanName]); // eslint-disable-line react-hooks/exhaustive-deps

  // New lines in the window on screen count as read once they are on screen.
  useEffect(() => {
    if (document.visibilityState === "visible" && isAtBottomRef.current) saveMarker(activeNet, activeChanName, false);
  }, [activeMsgs.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Coming back to the tab: catch up with what other devices have read.
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState !== "visible") return;
      saveMarker(activeNet, activeChanName, true);
      refreshUnread();
    };
    document.addEventListener("visibilitychange", onVis);
    const t = setInterval(() => { if (document.visibilityState === "visible") refreshUnread(); }, 60000);
    return () => { document.removeEventListener("visibilitychange", onVis); clearInterval(t); };
  }, [activeNet, activeChanName, saveMarker, refreshUnread]);

  // Counts come from the bouncer, so they are fetched again whenever a window
  // appears or a replay finishes; the requests are merged into one.
  useEffect(() => {
    if (networkOrder.length > 0) refreshUnread();
  }, [state.replaying, networkOrder.length, Object.keys(channels).length, refreshUnread]); // eslint-disable-line react-hooks/exhaustive-deps

  const markAllRead = useCallback(() => {
    API.markAllRead();
    dispatch({ type:"CLEAR_ALL_UNREAD" });
    firstUnreadRef.current = {};
    setUnreadBanner(null);
  }, []);
  useEffect(() => {
    const onKey = e => { if (e.key === "Escape" && e.shiftKey) { e.preventDefault(); markAllRead(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [markAllRead]);

  // ── command handler ────────────────────────────────────────────────────────
  const [replyTo, setReplyTo] = useState(null);   // { netId, chan, msgid, nick, text }
  const replyRef = useRef(null);
  replyRef.current = replyTo;
  const clearReply = useCallback(() => setReplyTo(null), []);
  const [thread, setThread] = useState(null);     // { netId, msgid }
  const [showSaved, setShowSaved] = useState(false);
  useEffect(() => { loadSaved(); }, []);
  const handleSend = useCallback((...a) => handleSendTextImpl({ capsInfo: id => ({ offered: capsRef.current.offered?.[id] || [], acked: capsRef.current.caps?.[id] || [] }), replyRef, clearReply, checkNick, activeNet, networksRef, myNickRef, connections, activeChanName, ensureChan, addSys, dispatch, reconnectNetwork, disconnectNetwork, loadChannelHistory }, ...a), [activeNet, activeChanName, addSys, ensureChan, connectNetwork, reconnectNetwork, disconnectNetwork, clearReply]);
  // Note: reads networks/myNick/channels via refs — not in dep array on purpose

  const handlePhotoUpload = useCallback((...a) => handlePhotoUploadImpl({ addSys, activeNet, activeChanName, handleSend }, ...a), [activeNet, activeChanName, addSys, handleSend]);

  const handleCodeUpload = useCallback((...a) => handleCodeUploadImpl({ addSys, activeNet, activeChanName, handleSend }, ...a), [activeNet, activeChanName, addSys, handleSend]);

  // ── derived ────────────────────────────────────────────────────────────────
  const activeNetObj  = activeNet ? networks[activeNet] : null;
  const activeChanObj = activeMsgKey ? (channels[activeMsgKey]||{}) : {};
  const activeMembers = activeChanObj.members || {};
  const activeTopic   = activeChanObj.topic   || "";
  const currentNick   = activeNet ? (myNick[activeNet]||"") : "";
  const isConnected   = activeNetObj?.status==="connected";

  // A reply or an open thread belongs to the window it was started in.
  useEffect(() => { setReplyTo(null); setThread(null); }, [activeNet, activeChanName]);
  const replyIndex = useMemo(() => indexReplies(activeMsgs), [activeMsgs]);

  // Show one message in the chat, loading the part of history around it if needed.
  const jumpToParent = useCallback(async (msgid) => {
    let id = msgid;
    if (!msgsRef.current?.querySelector(`[data-mid="${CSS.escape(id)}"]`)) {
      suppressBadgeRef.current = true;
      id = await jumpToMessage(activeNet, activeChanName, { msgid });
      if (!id) return;
      shouldPinBottomRef.current = false;
      isAtBottomRef.current = false;
    }
    setHighlightId(id);
    setTimeout(() => setHighlightId(h => (h === id ? "" : h)), 4000);
  }, [activeNet, activeChanName, jumpToMessage]);

  capsRef.current = { caps: state.caps, offered: state.offered };
  const caps = state.caps?.[activeNet] || EMPTY_CAPS;
  const ownMsg = useCallback(msg => (msg.nick || "").toLowerCase() === (myNickRef.current[activeNet] || "").toLowerCase(), [activeNet]);

  // What the hover bar on a message can do.
  const msgActions = useMemo(() => ({
    react: (msg, emoji) => {
      const conn = connections.current[activeNet];
      if (!conn?.ready || !msg.msgid || !activeChanName) return;
      const me = myNickRef.current[activeNet];
      // Without message-tags the bouncer cannot pass a reaction on. Say so once
      // per network instead of showing a count only this person sees.
      const unsent = reactionNotice(capsRef.current.caps?.[activeNet]);
      if (unsent && !reactWarned.current[activeNet]) { reactWarned.current[activeNet] = true; addSys(activeNet, activeChanName, unsent); }
      const remove = mine(reactionsFor(activeNet, msg.msgid), emoji, me);
      conn.send(reactionLine(activeChanName, msg.msgid, emoji, remove));
      // Shown at once. A server that echoes it back changes nothing.
      if (remove) removeReaction(activeNet, msg.msgid, me, emoji); else addReaction(activeNet, msg.msgid, me, emoji);
    },
    reply: msg => setReplyTo({ netId: activeNet, chan: activeChanName, msgid: msg.msgid, nick: msg.nick, text: quoteText(msg.text, 100) }),
    canEdit: msg => ownMsg(msg) && !!msg.msgid && caps.includes("message-tags") && !msg.text.startsWith(`* ${msg.nick} `),
    canDelete: msg => ownMsg(msg) && !!msg.msgid && caps.includes("draft/message-redaction"),
    edit: (msg, text) => {
      const conn = connections.current[activeNet];
      if (conn?.ready && msg.msgid && text.trim()) conn.send(`@+draft/edit=${msg.msgid} PRIVMSG ${activeChanName} :${text.trim()}`);
    },
    remove: msg => {
      const conn = connections.current[activeNet];
      if (conn?.ready && msg.msgid) conn.send(`REDACT ${activeChanName} ${msg.msgid}`);
    },
    isSaved: msg => !!findSaved(activeNet, msg.msgid),
    toggleSave: msg => {
      const cur = findSaved(activeNet, msg.msgid);
      if (cur) unsave(cur); else saveMessage(activeNet, activeChanName, msg);
    },
    remind: (msg, at) => { saveMessage(activeNet, activeChanName, msg, at); },
    findMessage: msgid => replyIndex.byMsgid.get(msgid) || null,
    replyCount: msgid => replyIndex.replies.get(msgid) || 0,
    jumpTo: jumpToParent,
    openThread: msg => setThread({ netId: activeNet, msgid: msg.msgid }),
  }), [activeNet, activeChanName, replyIndex, jumpToParent, caps, ownMsg]);

  // Reactions are kept by the server, so load the ones for the window that is
  // open, again after a reconnect.
  useEffect(() => {
    if (activeNet && activeChanName && activeChanName !== STATUS_CHAN) loadReactions(activeNet, activeChanName);
  }, [activeNet, activeChanName, isConnected]);
  const isStatusChan  = activeChanName===STATUS_CHAN;

  const owners  = Object.entries(activeMembers).filter(([,p])=>p==="~");
  const admins  = Object.entries(activeMembers).filter(([,p])=>p==="&");
  const ops     = Object.entries(activeMembers).filter(([,p])=>p==="@");
  const halfop  = Object.entries(activeMembers).filter(([,p])=>p==="%");
  const voiced  = Object.entries(activeMembers).filter(([,p])=>p==="+");
  const normal  = Object.entries(activeMembers).filter(([,p])=>!p);

  const openProfile = useCallback((netId, nick, role) => {
    startProfile(netId, nick);
    connections.current[netId]?.send(`WHOIS ${nick}`);
    setProfileCard({ netId, nick, role: role || "" });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Am I an op (or higher) in the active channel?
  const myPrefix = currentNick ? (activeMembers[currentNick]||"") : "";
  const amIop = myPrefix==="~"||myPrefix==="&"||myPrefix==="@";

  const theme = appTheme || "dark";
  const T = THEMES[theme] || THEMES.dark;
  const toggleTheme = appToggleTheme || (() => {});

  return (
    <ThemeCtx.Provider value={T}>
    <MsgSizeCtx.Provider value={MSG_SIZES[msgSize]}>
    <div style={{display:"flex",height:"100%",width:"100%",background:T.bg,
      overflow:"hidden",color:T.text,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>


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

      {profileCard&&(
        <ProfileCard netId={profileCard.netId} nick={profileCard.nick} role={profileCard.role}
          isSelf={profileCard.nick.toLowerCase()===(myNick[profileCard.netId]||"").toLowerCase()}
          networkName={networks[profileCard.netId]?.name}
          onClose={()=>setProfileCard(null)}
          onMessage={()=>{ openQuery(profileCard.netId,profileCard.nick); setProfileCard(null); }}
          onOpenChannel={name=>{ ensureChan(profileCard.netId,name); dispatch({type:"SET_ACTIVE_NET",id:profileCard.netId}); dispatch({type:"SET_ACTIVE_CHAN",netId:profileCard.netId,chan:name}); setProfileCard(null); }}
          onRawWhois={()=>{ const p=profileCard; connections.current[p.netId]?.send(`WHOIS ${p.nick}`); ensureChan(p.netId,p.nick); dispatch({type:"SET_ACTIVE_NET",id:p.netId}); dispatch({type:"SET_ACTIVE_CHAN",netId:p.netId,chan:p.nick}); setProfileCard(null); }}/>
      )}

      {showSearch&&(
        <SearchPanel key={searchPreset} preset={searchPreset} networks={networks} networkOrder={networkOrder} myNick={myNick}
          activeNet={activeNet} activeChan={activeChanName}
          onClose={()=>setShowSearch(false)} onOpen={goToResult}
          onOpenLogTools={()=>{ setShowSearch(false); setSettingsInitTab("logs"); setShowLogs(true); }}/>
      )}

      {showLogs&&(
        <UserSettingsModal onClose={()=>setShowLogs(false)}
          notifPerms={notifPerms} setNotifPerms={setNotifPerms}
          notifPrefs={notifPrefs} saveNotifPrefs={saveNotifPrefs} muted={muted}
          compactMode={compactMode} setCompactMode={setCompactMode}
          msgSize={msgSize} setMsgSize={setMsgSize}
          currentUser={me}
          onUpdated={updated=>{ setMe(updated); delete _avatarCache[updated.username]; }}
          onLogout={onLogout}
          theme={theme}
          onSelectTheme={appSetTheme}
          initialTab={settingsInitTab}
          onOpenSearch={()=>{ setShowLogs(false); setSearchPreset(""); setShowSearch(true); }}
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
          onProfile={()=>{ openProfile(userMenu.netId,userMenu.nick,userMenu.pfx); setUserMenu(null); }}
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
              <span style={{fontSize:12,color:T.textFaint,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"}}>
                {ctxMenu.net.host}:{ctxMenu.net.port}
              </span>
            </div>
            <CtxItem icon="⚙" label="Edit Settings" onClick={()=>{setNetSettings(ctxMenu.net);setCtxMenu(null);}}/>
            <CtxItem icon="🔔" label="Notifications…" onClick={()=>{setNotifyFor({netId:ctxMenu.net.id,netName:ctxMenu.net.name,network:true});setCtxMenu(null);}}/>
            {(ctxMenu.net.status==="disconnected"||ctxMenu.net.status==="error")&&(
              <CtxItem icon="⚡" label="Connect to IRC" color={T.green} onClick={()=>{reconnectNetwork(ctxMenu.net);setCtxMenu(null);}}/>
            )}
            {ctxMenu.net.status==="connected"&&(
              <CtxItem icon="✕" label="Disconnect from IRC" color={T.red} onClick={()=>{disconnectNetwork(ctxMenu.net.id);setCtxMenu(null);}}/>
            )}
            <div style={{borderTop:`1px solid ${T.borderFaint}`,margin:"4px 0 2px",padding:"4px 12px 2px"}}>
              <span style={{fontSize:11,color:T.textFaint,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",userSelect:"none"}}>Sort Channels</span>
            </div>
            {[["alpha","⇅","Alphabetical"],["recent","🕐","Recent Activity"],["manual","⠿","Manual Order"]].map(([mode,icon,label])=>(
              <CtxItem key={mode} icon={(chanSortMode[ctxMenu.net.id]||"alpha")===mode?"✓":icon} label={label}
                color={(chanSortMode[ctxMenu.net.id]||"alpha")===mode?T.accent:undefined}
                onClick={()=>{setChanSortMode(prev=>({...prev,[ctxMenu.net.id]:mode}));setCtxMenu(null);}}/>
            ))}
          </div>
        </div>
      )}

      <ContextMenus openNotify={setNotifyFor} notifPrefs={notifPrefs} saveNotifPrefs={saveNotifPrefs} openProfile={openProfile} activeMembers={activeMembers} activeNet={activeNet} openQuery={openQuery} chanCtxMenu={chanCtxMenu} setChanCtxMenu={setChanCtxMenu} isStarred={isStarred} toggleStar={toggleStar} isMuted={isMuted} toggleMute={toggleMute} isDefault={isDefault} toggleDefault={toggleDefault} connections={connections} dispatch={dispatch} dmCtxMenu={dmCtxMenu} setDmCtxMenu={setDmCtxMenu} ensureChan={ensureChan} setIgnoredNicks={setIgnoredNicks} monitorUnsupportedRef={monitorUnsupportedRef} msgNickMenu={msgNickMenu} setMsgNickMenu={setMsgNickMenu} channels={channels}/>
      {isMobile&&digest&&<AwayDigest digest={digest} away={digestAway} isMobile={isMobile} showingAll={digestAll}
          onOpen={openDigestPlace} onMarkRead={markDigestPlaceRead}
          onMarkAll={()=>{ markAllRead(); setDigest(null); }}
          onShowAll={()=>loadDigest(true)} onDismiss={()=>setDigest(null)}/>}
      {notifyFor&&<NotifyDialog target={notifyFor} notifPrefs={notifPrefs} saveNotifPrefs={saveNotifPrefs} isMuted={isMuted} onClose={()=>setNotifyFor(null)}/>}

      {/* ── Mobile overlay ── */}
      {sidebarOpen&&isMobile&&(
        <div onClick={()=>setSidebarOpen(false)}
          style={{position:"fixed",inset:0,background:"#00000060",zIndex:200}} />
      )}

      {/* ── Sidebar ── */}
      {(!isMobile&&showLeftSidebar||sidebarOpen)&&<Sidebar
        topCard={!isMobile&&digest?<AwayDigest digest={digest} away={digestAway} isMobile={isMobile} showingAll={digestAll}
                  onOpen={openDigestPlace} onMarkRead={markDigestPlaceRead}
                  onMarkAll={()=>{ markAllRead(); setDigest(null); }}
                  onShowAll={()=>loadDigest(true)} onDismiss={()=>setDigest(null)}/>:null}
        isMobile={isMobile}
        leftWidth={leftWidth}
        unreadOnly={unreadOnly}
        setUnreadOnly={setUnreadOnly}
        setSidebarOpen={setSidebarOpen}
        setShowAddNet={setShowAddNet}
        networkOrder={networkOrder}
        networks={networks}
        channels={channels}
        unread={unread}
        mentions={mentions}
        isMuted={isMuted}
        collapsed={collapsed}
        setCollapsed={setCollapsed}
        compactMode={compactMode}
        activeNet={activeNet}
        activeChan={activeChan}
        dispatch={dispatch}
        loadChannelHistory={loadChannelHistory}
        chanSortMode={chanSortMode}
        messages={messages}
        chanManualOrder={chanManualOrder}
        starred={starred}
        ensureChan={ensureChan}
        draggingNetId={draggingNetId}
        dragOverNetId={dragOverNetId}
        setDragOverNetId={setDragOverNetId}
        setDraggingNetId={setDraggingNetId}
        setCtxMenu={setCtxMenu}
        setNetSettings={setNetSettings}
        presence={presence}
        setChanCtxMenu={setChanCtxMenu}
        setDmCtxMenu={setDmCtxMenu}
        draggingChan={draggingChan}
        dragOverChan={dragOverChan}
        setDraggingChan={setDraggingChan}
        setDragOverChan={setDragOverChan}
        setChanManualOrder={setChanManualOrder}
        connections={connections}
        me={me}
        setSettingsInitTab={setSettingsInitTab}
        setShowLogs={setShowLogs}
        currentNick={currentNick}
        onLogout={onLogout} onMarkAllRead={markAllRead} onMentions={()=>{ setSearchPreset("mentions"); setShowSearch(true); }}
        onAdmin={onAdmin}
      />}

      {!isMobile&&showLeftSidebar&&<div
        onMouseDown={e=>{e.preventDefault();document.body.style.cursor="col-resize";resizeDragRef.current={side:"left",startX:e.clientX,startWidth:leftWidth};}}
        style={{width:4,flexShrink:0,cursor:"col-resize",background:"transparent",alignSelf:"stretch",zIndex:5}}
        onMouseEnter={e=>e.currentTarget.style.background=T.border}
        onMouseLeave={e=>e.currentTarget.style.background="transparent"}
      />}

      {/* ── Main area ── */}
      <div style={{flex:1,display:"flex",flexDirection:"column",overflow:"hidden",minWidth:0}}>


      <ChatHeader onSaved={()=>setShowSaved(s=>!s)} onSearch={()=>{ setSearchPreset(""); setShowSearch(true); }} isMobile={isMobile} setSidebarOpen={setSidebarOpen} setShowLeftSidebar={setShowLeftSidebar} showLeftSidebar={showLeftSidebar} activeChanName={activeChanName} isStatusChan={isStatusChan} activeNetObj={activeNetObj} activeTopic={activeTopic} isConnected={isConnected} setShowUsersMobile={setShowUsersMobile} setShowUsers={setShowUsers} showUsersMobile={showUsersMobile} showUsers={showUsers} activeMembers={activeMembers} networkOrder={networkOrder}/>

        {/* Messages + member list */}
        <div style={{flex:1,display:"flex",overflow:"hidden",position:"relative"}}>
      <MsgActionsContext.Provider value={isStatusChan?null:msgActions}>
      <MessageList unreadCursor={unreadBanner&&unreadBanner.key===activeMsgKey?unreadBanner.cursor:""} highlightId={highlightId} msgsRef={msgsRef} activeMsgs={activeMsgs} activeChanName={activeChanName} isStatusChan={isStatusChan} loadingChans={loadingChans} loadingOlder={!!loadingOlder[activeMsgKey]} reachedStart={!!historyPagesRef.current[activeMsgKey] && !historyPagesRef.current[activeMsgKey].hasOlder} activeMsgKey={activeMsgKey} currentNick={currentNick} setMsgNickMenu={setMsgNickMenu} activeNet={activeNet} onMediaLoad={onMediaLoad} bottomRef={bottomRef}/>
      </MsgActionsContext.Provider>
          {showSaved&&(
            <SavedPanel myNick={currentNick} networks={state.networks} onClose={()=>setShowSaved(false)}
              onOpen={it=>{ setShowSaved(false); goToResult({ network_id:it.network_id, channel:it.target, msgid:it.msgid }); }}/>
          )}
          {thread&&thread.netId===activeNet&&!isStatusChan&&(
            <ThreadPanel netId={thread.netId} msgid={thread.msgid} myNick={currentNick}
              onClose={()=>setThread(null)} onJump={jumpToParent}/>
          )}

          {unreadBanner&&unreadBanner.key===activeMsgKey&&!state.detached[activeMsgKey]&&(
            <div style={{position:"absolute",top:8,left:"50%",transform:"translateX(-50%)",zIndex:21,
              background:T.bgPanel,border:`1px solid ${T.red||"#f66"}`,borderRadius:20,padding:"6px 8px 6px 16px",
              fontSize:14,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",display:"flex",alignItems:"center",gap:10,
              boxShadow:"0 2px 10px rgba(0,0,0,0.4)",color:T.text,whiteSpace:"nowrap",maxWidth:"94%"}}>
              <span>{unreadSummary(unreadBanner.count,new Date(Number(String(unreadBanner.cursor).split(".")[0])/1000).toISOString())}</span>
              <button onClick={()=>{
                  const el=document.getElementById("kc-unread-divider");
                  if (el) el.scrollIntoView({block:"start"});
                  else jumpToMessage(activeNet,activeChanName,{cursor:unreadBanner.cursor});
                }}
                style={{background:T.accent,border:"none",color:"#0a1628",fontWeight:700,borderRadius:14,padding:"4px 12px",cursor:"pointer",fontSize:13}}>
                Jump to first unread
              </button>
              <button onClick={()=>setUnreadBanner(null)} aria-label="Dismiss"
                style={{background:"transparent",border:"none",color:T.textFaint,cursor:"pointer",fontSize:18,lineHeight:1,padding:"0 6px"}}>×</button>
            </div>
          )}
          {state.detached[activeMsgKey]&&(
            <div style={{position:"absolute",bottom:12,left:"50%",transform:"translateX(-50%)",zIndex:21,
              background:T.bgPanel,border:`1px solid ${T.accentDim}`,borderRadius:20,padding:"6px 8px 6px 16px",
              fontSize:14,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",display:"flex",alignItems:"center",gap:10,
              boxShadow:"0 2px 10px rgba(0,0,0,0.4)",color:T.text,whiteSpace:"nowrap"}}>
              Viewing older messages{(state.behind[activeMsgKey]||0)>0?` · ${state.behind[activeMsgKey]} new`:""}
              <button onClick={()=>jumpToLatest(activeNet,activeChanName).then(()=>{ setHighlightId(""); suppressBadgeRef.current=true; isAtBottomRef.current=true; requestAnimationFrame(()=>scrollToBottom()); })}
                style={{background:T.accent,border:"none",color:"#0a1628",fontWeight:700,borderRadius:14,padding:"4px 12px",cursor:"pointer",fontSize:13}}>
                Jump to latest
              </button>
            </div>
          )}

          {/* New messages badge — floats over message panel when scrolled up */}
          {newMsgCount > 0 && (
            <div onClick={()=>scrollToBottom(true)}
              style={{position:"absolute",bottom:12,left:"50%",transform:"translateX(-50%)",
                zIndex:20,cursor:"pointer",
                background:T.accent,color:"#fff",
                borderRadius:20,padding:"5px 16px",
                fontSize:14,fontFamily:"'Inter var','Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",fontWeight:600,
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

      <MemberList isStatusChan={isStatusChan} activeChanName={activeChanName} isMobile={isMobile} showUsersMobile={showUsersMobile} showUsers={showUsers} rightWidth={rightWidth} owners={owners} admins={admins} ops={ops} halfop={halfop} voiced={voiced} normal={normal} setUserMenu={setUserMenu} activeNet={activeNet}/>
        </div>

        {activeChanName&&(
          <InputBar
            onSend={handleSend}
            onPhotoUpload={!isStatusChan ? handlePhotoUpload : undefined}
            onCodeUpload={!isStatusChan ? handleCodeUpload : undefined}
            netId={activeNet} target={activeChanName}
            canSchedule={!isStatusChan} networkNames={Object.fromEntries(Object.entries(networks).map(([id,n])=>[id,n.name]))}
            onTyping={isConnected&&!isStatusChan&&caps.includes("message-tags")&&!/serv$/i.test(activeChanName||"")?(s=>connections.current[activeNet]?.send(`@+typing=${s} TAGMSG ${activeChanName}`)):undefined}
            replyTo={replyTo&&replyTo.netId===activeNet&&replyTo.chan===activeChanName?replyTo:null} onCancelReply={clearReply}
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
    </MsgSizeCtx.Provider>
    </ThemeCtx.Provider>
  );
}
