// Passkeys (WebAuthn) in the browser: turning what the server sends into what
// the browser's credentials API wants, and the browser's answer back into JSON.
// Binary values travel as base64url text.

export const supported = (env = globalThis) =>
  !!(env.PublicKeyCredential && env.navigator && env.navigator.credentials && env.navigator.credentials.create && env.navigator.credentials.get);

export function fromB64(s) {
  const t = String(s).replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(t + "=".repeat((4 - (t.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export function toB64(buf) {
  const bytes = new Uint8Array(buf instanceof ArrayBuffer || ArrayBuffer.isView(buf) ? (buf.buffer ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) : buf) : buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const descriptors = list => (list || []).map(c => ({ ...c, id: fromB64(c.id) }));

// What the server sent to start registering -> arguments for credentials.create().
export function creationOptions(server) {
  const o = server.publicKey;
  return { publicKey: { ...o, challenge: fromB64(o.challenge), user: { ...o.user, id: fromB64(o.user.id) }, excludeCredentials: descriptors(o.excludeCredentials) } };
}

// What the server sent to start signing in -> arguments for credentials.get().
export function requestOptions(server) {
  const o = server.publicKey;
  const out = { ...o, challenge: fromB64(o.challenge) };
  if (o.allowCredentials) out.allowCredentials = descriptors(o.allowCredentials);
  return { publicKey: out };
}

// The browser's answer to credentials.create(), as JSON for the server.
export function registrationAnswer(cred) {
  const r = cred.response;
  const transports = typeof r.getTransports === "function" ? r.getTransports() : [];
  return {
    id: cred.id, rawId: toB64(cred.rawId), type: cred.type,
    response: { clientDataJSON: toB64(r.clientDataJSON), attestationObject: toB64(r.attestationObject), ...(transports.length ? { transports } : {}) },
  };
}

// The browser's answer to credentials.get(), as JSON for the server.
export function assertionAnswer(cred) {
  const r = cred.response;
  return {
    id: cred.id, rawId: toB64(cred.rawId), type: cred.type,
    response: {
      clientDataJSON: toB64(r.clientDataJSON), authenticatorData: toB64(r.authenticatorData), signature: toB64(r.signature),
      ...(r.userHandle && r.userHandle.byteLength ? { userHandle: toB64(r.userHandle) } : {}),
    },
  };
}

// A sentence for a failure of the browser's credentials API.
export function passkeyErrorText(err) {
  switch (err && err.name) {
    case "NotAllowedError": case "AbortError": return "The passkey request was cancelled or timed out.";
    case "InvalidStateError": return "This device already has a passkey for your account.";
    case "NotSupportedError": return "This device or browser cannot make a passkey that works for sign-in.";
    case "SecurityError": return "Passkeys do not work at this address. Open KoreChat at the address it was set up for, over https.";
    case "ConstraintError": return "This device cannot verify you (a PIN, fingerprint or face is needed for passkeys).";
    default: return "The passkey could not be used" + (err && err.message ? ": " + err.message : ".");
  }
}
