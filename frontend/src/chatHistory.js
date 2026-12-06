import { MAX_MSGS, STATUS_CHAN, isChanName } from "./state.js";
// What is known about how far back a window has been loaded:
// { cursor, hasOlder, loading }. The cursor comes from the server and marks
// the oldest row loaded, so the next page starts exactly where this ended.
function setPage(ref, key, data) {
  if (!data || !Array.isArray(data.entries)) return;
  const cur = ref.current[key];
  // Keep the oldest cursor if a newer-than-that page arrives later.
  if (cur && cur.cursor && !data.older_cursor) return;
  ref.current[key] = { cursor: data.older_cursor || (cur && cur.cursor) || "", hasOlder: !!data.has_older, loading: false };
}

const toChat = e => (e.type === "PRIVMSG" || e.type === "NOTICE") ? {
  type: "message", nick: e.nick, text: e.text, time: e.timestamp,
  id: e.msgid || `log-${e.id}`, msgid: e.msgid || "", replyTo: e.reply_to || "", edited: !!e.edited, deleted: !!e.redacted,
} : null;
const MEMBERSHIP = new Set(["JOIN","PART","QUIT","KICK","MODE"]);
const toMembership = e => MEMBERSHIP.has(e.type) ? {
  type: "system", subtype: "membership", nick: e.nick, text: e.text, time: e.timestamp,
  id: e.msgid || `log-${e.id}`, msgid: e.msgid || "",
} : null;

// Load one page of older history for a window, as the user scrolls up.
// Resolves with how many messages were added.
export function loadOlderHistory(c, netId, chan, { limit=100 }={}) {
  const { historyPagesRef, setLoadingOlder, ensureChan, dispatch, messagesRef } = c;
  const key = `${netId}::${chan}`;
  const st = historyPagesRef.current[key];
  if (!st || !st.hasOlder || st.loading || !st.cursor) return Promise.resolve(0);
  if ((messagesRef.current[key] || []).length >= MAX_MSGS - limit) return Promise.resolve(0);
  st.loading = true;
  setLoadingOlder(prev => ({ ...prev, [key]: true }));

  const params = new URLSearchParams({ network_id: netId, limit: String(limit), before: st.cursor });
  if (chan === STATUS_CHAN) params.set("server_only", "true");
  else if (isChanName(chan)) { params.set("channel", chan); params.set("kind", "all"); }
  else params.set("conversation", chan);

  return fetch(`/api/v1/history?${params}`, { credentials:"include" })
    .then(r => { if (!r.ok) throw new Error(`history ${r.status}`); return r.json(); })
    .then(data => {
      const msgs = (data.entries || []).map(e => toChat(e) || toMembership(e)).filter(Boolean);
      historyPagesRef.current[key] = { cursor: data.older_cursor || st.cursor, hasOlder: !!data.has_older, loading: false };
      if (msgs.length) { ensureChan(netId, chan); dispatch({ type:"PREPEND_MSGS", netId, chan, msgs }); }
      return msgs.length;
    })
    .catch(() => { st.loading = false; return 0; })
    .finally(() => setLoadingOlder(prev => { const n = { ...prev }; delete n[key]; return n; }));
}


export function loadServerHistory(c, netId, { limit=150, force=false }={}) {
  const { loadedHistoryRef, historyPagesRef, messagesRef, ensureChan, dispatch } = c;
    const key = `${netId}::${STATUS_CHAN}::server`;
    if (!force && loadedHistoryRef.current.has(key)) return;
    if (force) loadedHistoryRef.current.delete(key);
    loadedHistoryRef.current.add(key);

    const existingMsgs = messagesRef.current[`${netId}::${STATUS_CHAN}`] || [];
    const validTimes = existingMsgs
      .map(m => (m.time ? new Date(m.time).getTime() : 0))
      .filter(t => t > 0);
    const oldestExisting = validTimes.length ? Math.min(...validTimes) : null;

    const params = new URLSearchParams({ network_id: netId, server_only: "true", limit: String(limit) });
    if (oldestExisting !== null) params.set("before_time", new Date(oldestExisting).toISOString());

    fetch(`/api/v1/history?${params}`, { credentials:"include" })
      .then(r => { if (!r.ok) throw new Error(`history ${r.status}`); return r.json(); })
      .then(data => {
        setPage(historyPagesRef, key, data);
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
}

export function loadChannelHistory(c, netId, chan, { limit=150, force=false }={}) {
  const { loadedHistoryRef, historyPagesRef, setLoadingChans, messagesRef, ensureChan, dispatch, connections } = c;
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

    const params = new URLSearchParams({ network_id: netId, limit: String(limit) });
    if (isChannel) params.set("channel", chan);
    // Direct messages: exact conversation match, so your own messages are
    // included and "bob" no longer matches "bobby".
    else if (isDM)  params.set("conversation", chan);
    // Fetch only entries that are strictly older than what we already have.
    if (oldestExisting !== null) params.set("before_time", new Date(oldestExisting).toISOString());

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
        replyTo: e.reply_to || "", edited: !!e.edited, deleted: !!e.redacted,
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

    fetch(`/api/v1/history?${params}`, { credentials:"include" })
      .then(r => { if (!r.ok) throw new Error(`history ${r.status}`); return r.json(); })
      .then(data => {
        clearLoading();
        setPage(historyPagesRef, key, data);
        if (!data?.entries?.length) return;
        const msgs = data.entries.map(toMsgLog).filter(Boolean);
        ensureChan(netId, chan);
        dispatch({ type:"PREPEND_MSGS", netId, chan, msgs });

        // IRCv3 CHATHISTORY gap-fill: ask the server for any messages newer
        // than our most-recent log entry.  This covers the window between the
        // last persisted message and the start of the live ring buffer.
        // Pages are oldest first, so the newest entry is last.
        if (!isChannel) return;
        const newestLogTs = data.entries[data.entries.length-1]?.timestamp;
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
        kind: "membership",
        after_time: sinceTs,
        limit: "300",
        channel: chan,
      });
      fetch(`/api/v1/history?${mParams}`, { credentials:"include" })
        .then(r => (r.ok ? r.json() : null))
        .then(data => {
          if (!data?.entries?.length) return;
          const msgs = data.entries.map(toMembershipMsg).filter(Boolean);
          if (msgs.length) dispatch({ type:"PREPEND_MSGS", netId, chan, msgs });
        })
        .catch(() => {});
    }
}

// ── Jumping around the history ────────────────────────────────────────────────

function windowParams(netId, chan) {
  const p = new URLSearchParams({ network_id: netId });
  if (chan === STATUS_CHAN) p.set("server_only", "true");
  else if (isChanName(chan)) { p.set("channel", chan); p.set("kind", "all"); }
  else p.set("conversation", chan);
  return p;
}
const toAny = e => toChat(e) || toMembership(e);

// Show the part of a conversation around one message (a search result). The
// window is detached from the live end until the user returns to the latest.
// Resolves with the id of the message to scroll to, or "" if it was not found.
export function jumpToMessage(c, netId, chan, { cursor, msgid }) {
  const { historyPagesRef, ensureChan, dispatch } = c;
  const key = `${netId}::${chan}`;
  const params = windowParams(netId, chan);
  params.set("limit", "80");
  if (cursor) params.set("around", cursor); else params.set("around_msgid", msgid);
  return fetch(`/api/v1/history?${params}`, { credentials:"include" })
    .then(r => { if (!r.ok) throw new Error(`history ${r.status}`); return r.json(); })
    .then(data => {
      const entries = data.entries || [];
      const msgs = entries.map(toAny).filter(Boolean);
      if (!msgs.length) return "";
      ensureChan(netId, chan);
      historyPagesRef.current[key] = {
        cursor: data.older_cursor || "", hasOlder: !!data.has_older, loading: false,
        newerCursor: data.newer_cursor || "", hasNewer: !!data.has_newer,
      };
      dispatch({ type:"REPLACE_MSGS", netId, chan, msgs, detached: !!data.has_newer });
      const hit = entries.find(e => (cursor && e.cursor === cursor) || (msgid && e.msgid === msgid));
      return hit ? (hit.msgid || `log-${hit.id}`) : "";
    })
    .catch(() => "");
}

// While viewing older history, load the next newer page. When there is
// nothing newer the window rejoins the live end.
export function loadNewerHistory(c, netId, chan, { limit=100 }={}) {
  const { historyPagesRef, setLoadingNewer, dispatch } = c;
  const key = `${netId}::${chan}`;
  const st = historyPagesRef.current[key];
  if (!st || !st.hasNewer || st.loadingNewer || !st.newerCursor) return Promise.resolve(0);
  st.loadingNewer = true;
  setLoadingNewer(prev => ({ ...prev, [key]: true }));
  const params = windowParams(netId, chan);
  params.set("limit", String(limit));
  params.set("after", st.newerCursor);
  return fetch(`/api/v1/history?${params}`, { credentials:"include" })
    .then(r => { if (!r.ok) throw new Error(`history ${r.status}`); return r.json(); })
    .then(data => {
      const msgs = (data.entries || []).map(toAny).filter(Boolean);
      st.newerCursor = data.newer_cursor || st.newerCursor;
      st.hasNewer = !!data.has_newer;
      st.loadingNewer = false;
      if (msgs.length) dispatch({ type:"PREPEND_MSGS", netId, chan, msgs });
      if (!st.hasNewer) dispatch({ type:"SET_DETACHED", netId, chan, value:false });
      return msgs.length;
    })
    .catch(() => { st.loadingNewer = false; return 0; })
    .finally(() => setLoadingNewer(prev => { const n = { ...prev }; delete n[key]; return n; }));
}

// Leave a jumped-to position: reload the newest page and rejoin live traffic.
export function jumpToLatest(c, netId, chan) {
  const { historyPagesRef, dispatch } = c;
  const key = `${netId}::${chan}`;
  const params = windowParams(netId, chan);
  params.set("limit", "150");
  return fetch(`/api/v1/history?${params}`, { credentials:"include" })
    .then(r => { if (!r.ok) throw new Error(`history ${r.status}`); return r.json(); })
    .then(data => {
      const msgs = (data.entries || []).map(toAny).filter(Boolean);
      historyPagesRef.current[key] = { cursor: data.older_cursor || "", hasOlder: !!data.has_older, loading: false };
      dispatch({ type:"REPLACE_MSGS", netId, chan, msgs, detached:false });
      return msgs.length;
    })
    .catch(() => 0);
}
