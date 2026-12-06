// Checking whether a nick is online when a conversation with them is opened.
// The check is an ISON request. Replies come back in order, so each network
// keeps a queue of the nicks asked about.

export function queueNickCheck(queues, netId, nick) {
  (queues[netId] = queues[netId] || []).push(nick);
}

// Match an ISON reply (the text is the list of nicks that are online) to the
// oldest outstanding check. Returns null if nothing was waiting.
export function resolveNickCheck(queues, netId, replyText) {
  const q = queues[netId];
  if (!q || q.length === 0) return null;
  const nick = q.shift();
  const online = (replyText || "").trim().split(/\s+/).filter(Boolean).map(n => n.toLowerCase());
  return { nick, online: online.includes(nick.toLowerCase()) };
}

export const offlineNotice = nick =>
  `${nick} is not online right now. You can still read your history here, but anything you send will not be delivered.`;

export const noSuchNickNotice = nick =>
  `${nick} is not online, so your message was not delivered.`;
