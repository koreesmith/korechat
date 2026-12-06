import { WS_BASE } from "./config.js";

// ─── WebSocket factory ────────────────────────────────────────────────────────
// openWS returns a handle that auto-reconnects on drop with exponential backoff.
// onLine is called for each IRC line. onReconnect fires after a successful
// reconnect so the caller can re-dispatch REPLAY_START etc.
export function openWS({ networkId, onLine, onDisconnect, onReconnect, onAuthExpired }) {
  const url       = () => `${WS_BASE}/ws?network=${networkId}`;
  let ws          = null;
  let dead        = false;
  let retries     = 0;
  let retryTimer  = null;
  let heartbeat   = null;
  let notifiedDisconnect = false; // only fire onDisconnect once per outage
  let everConnected = false;       // true once the first onopen fires

  function stopHeartbeat() {
    clearInterval(heartbeat);
    heartbeat = null;
  }

  function startHeartbeat(socket) {
    stopHeartbeat();
    // 45s heartbeat — keeps the WS alive through nginx and any intermediate
    // proxies, and gives us a fast signal if the connection has gone silent.
    heartbeat = setInterval(() => {
      if (socket.readyState === WebSocket.OPEN) socket.send("PING :kc-heartbeat\r\n");
    }, 45 * 1000);
  }

  function scheduleRetry() {
    clearTimeout(retryTimer);
    const delay = Math.min(1000 * Math.pow(2, retries), 30000);
    retries++;
    retryTimer = setTimeout(() => connect(true), delay);
  }

  function connect(isRetry) {
    if (dead) return;

    // Abandon any in-flight socket without letting its callbacks fire
    if (ws) {
      ws.onopen = ws.onclose = ws.onerror = ws.onmessage = null;
      ws.close();
      ws = null;
    }

    console.log(`[ws] connecting to ${url()} (retry=${isRetry}, retries=${retries})`);
    ws = new WebSocket(url());
    startHeartbeat(ws);

    ws.onmessage = e => e.data.split("\n").forEach(l => { l = l.trimEnd(); if (l) onLine(l); });

    ws.onopen = () => {
      console.log(`[ws] connected to ${url()}`);
      retries = 0;
      notifiedDisconnect = false;
      // Fire onReconnect whenever this is not the very first connection for this
      // handle — covers both internal retries (isRetry=true) and watchdog-forced
      // reconnects where connectNetwork() creates a fresh handle (isRetry=false)
      // but a previous connection for this network had already been established.
      if (isRetry || everConnected) {
        onReconnect?.();
      }
      everConnected = true;
    };

    ws.onclose = (e) => {
      if (dead) return;
      console.log(`[ws] closed: code=${e.code} reason=${e.reason} wasClean=${e.wasClean}`);
      stopHeartbeat();
      // Code 1008 = policy violation (auth failure from our backend).
      // Code 1006 = abnormal closure — on first disconnect this often means the
      // HTTP upgrade was rejected (likely a 401); on retries it usually means a
      // network drop.  Check auth on every 1006/1008 so we catch expiry reliably,
      // but only set dead=true (stop retrying) if auth is genuinely gone.
      if (e.code === 1008 || e.code === 1006) {
        fetch("/api/v1/auth/me", { credentials: "include" })
          .then(r => { if (r.status === 401) { dead = true; onAuthExpired?.(); } })
          .catch(() => {});
      }
      if (!notifiedDisconnect) {
        notifiedDisconnect = true;
        onDisconnect?.();
      }
      scheduleRetry();
    };

    ws.onerror = (e) => {
      console.log(`[ws] error:`, e);
    };
  }

  // On tab focus: reconnect only if the socket isn't already healthy.
  // Browsers throttle backgrounded tabs, freeze timers, and silently drop WS
  // connections — but only force a new connection if the current one is actually
  // broken.  Unconditional reconnects on every focus create needless churn and
  // can trigger the large-replay path repeatedly (each reconnect replays the
  // full ring buffer through the CDN proxy).
  function onVisibility() {
    if (document.visibilityState !== "visible") return;
    // If the socket is open and we've confirmed it recently (heartbeat OK),
    // leave it alone.  Only intervene when the connection is already gone.
    if (ws && ws.readyState === WebSocket.OPEN) return;
    clearTimeout(retryTimer);
    retries = 0;
    connect(true);
  }
  document.addEventListener("visibilitychange", onVisibility);

  connect(false);

  return {
    send:  (raw) => { if (ws?.readyState === WebSocket.OPEN) ws.send(raw + "\r\n"); },
    close: () => {
      dead = true;
      stopHeartbeat();
      clearTimeout(retryTimer);
      document.removeEventListener("visibilitychange", onVisibility);
      if (ws) { ws.onopen = ws.onclose = ws.onerror = ws.onmessage = null; ws.close(); }
    },
    // ready: true when the socket is open and usable.
    get ready() { return ws?.readyState === WebSocket.OPEN; },
    // connecting: true while an attempt is in progress (CONNECTING state or a
    // retry is scheduled). The watchdog uses this to avoid tearing down a socket
    // that is actively trying to establish — only intervene when the loop is idle.
    get connecting() {
      if (dead) return false;
      if (retryTimer !== null) return true;
      return ws !== null && ws.readyState !== WebSocket.CLOSED && ws.readyState !== WebSocket.CLOSING;
    },
  };
}
