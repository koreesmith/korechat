import { STATUS_CHAN, isChanName } from "./state.js";

export function loadServerHistory(c, netId, { limit=150, force=false }={}) {
  const { loadedHistoryRef, messagesRef, ensureChan, dispatch } = c;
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
}

export function loadChannelHistory(c, netId, chan, { limit=150, force=false }={}) {
  const { loadedHistoryRef, setLoadingChans, messagesRef, ensureChan, dispatch, connections } = c;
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
}
