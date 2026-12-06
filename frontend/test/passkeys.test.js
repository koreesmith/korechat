import { test } from "node:test";
import assert from "node:assert/strict";
import { fromB64, toB64, creationOptions, requestOptions, registrationAnswer, assertionAnswer, passkeyErrorText, supported } from "../src/passkeys.js";

const bytes = (...n) => new Uint8Array(n).buffer;
const same = (buf, ...n) => assert.deepEqual([...new Uint8Array(buf)], n);

test("base64url round trips every length, with no padding or url-unsafe characters", () => {
  for (let len = 0; len < 70; len++) {
    const src = new Uint8Array(len).map((_, i) => (i * 37 + len) & 255);
    const text = toB64(src.buffer);
    assert.match(text, /^[A-Za-z0-9_-]*$/, `length ${len}`);
    assert.deepEqual([...new Uint8Array(fromB64(text))], [...src]);
  }
  assert.equal(toB64(bytes(251, 255, 254)), "-__-"); // the bytes that need - and _
  same(fromB64("-__-"), 251, 255, 254);
  assert.equal(toB64(bytes()), "");
});

test("toB64 accepts a typed array view as well as a buffer", () => {
  const big = new Uint8Array([9, 1, 2, 3, 9]);
  assert.equal(toB64(big.subarray(1, 4)), toB64(bytes(1, 2, 3)));
  assert.equal(toB64(new DataView(new Uint8Array([1, 2, 3]).buffer)), toB64(bytes(1, 2, 3)));
});

test("registration options from the server are decoded for the browser", () => {
  const server = { publicKey: {
    challenge: "AQID", rp: { id: "chat.example.org", name: "KoreChat" },
    user: { id: "BAUG", name: "alice", displayName: "Alice" },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }],
    excludeCredentials: [{ type: "public-key", id: "Bw", transports: ["internal"] }],
    authenticatorSelection: { residentKey: "required", userVerification: "required" }, attestation: "none", timeout: 60000,
  } };
  const o = creationOptions(server).publicKey;
  same(o.challenge, 1, 2, 3);
  same(o.user.id, 4, 5, 6);
  same(o.excludeCredentials[0].id, 7);
  assert.deepEqual(o.excludeCredentials[0].transports, ["internal"]);
  assert.equal(o.user.name, "alice");
  assert.equal(o.rp.id, "chat.example.org");
  assert.equal(o.authenticatorSelection.residentKey, "required");
  assert.equal(o.attestation, "none");
  assert.equal(o.timeout, 60000);
  assert.equal(server.publicKey.challenge, "AQID", "the server's object is not changed");
  // No existing passkeys: an empty list, not a crash.
  assert.deepEqual(creationOptions({ publicKey: { ...server.publicKey, excludeCredentials: undefined } }).publicKey.excludeCredentials, []);
});

test("sign-in options are decoded, and a sign-in with no list stays without one", () => {
  const o = requestOptions({ publicKey: { challenge: "AQID", rpId: "chat.example.org", userVerification: "required", timeout: 60000 } }).publicKey;
  same(o.challenge, 1, 2, 3);
  assert.equal(o.rpId, "chat.example.org");
  assert.equal(o.userVerification, "required");
  assert.equal("allowCredentials" in o, false, "an empty list would limit the choice, so none is sent");
  const listed = requestOptions({ publicKey: { challenge: "AQID", allowCredentials: [{ type: "public-key", id: "Bw" }] } }).publicKey;
  same(listed.allowCredentials[0].id, 7);
});

test("the answer to a registration is turned into JSON text", () => {
  const cred = { id: "Bw", rawId: bytes(7), type: "public-key", response: {
    clientDataJSON: bytes(1, 2), attestationObject: bytes(3, 4), getTransports: () => ["internal", "hybrid"] } };
  const a = registrationAnswer(cred);
  assert.deepEqual(a, { id: "Bw", rawId: "Bw", type: "public-key", response: { clientDataJSON: "AQI", attestationObject: "AwQ", transports: ["internal", "hybrid"] } });
  JSON.stringify(a); // plain data only
  const noTransports = registrationAnswer({ ...cred, response: { clientDataJSON: bytes(1), attestationObject: bytes(2) } });
  assert.equal("transports" in noTransports.response, false);
  const none = registrationAnswer({ ...cred, response: { ...cred.response, getTransports: () => [] } });
  assert.equal("transports" in none.response, false);
});

test("the answer to a sign-in is turned into JSON text, with the user handle when there is one", () => {
  const cred = { id: "Bw", rawId: bytes(7), type: "public-key", response: {
    clientDataJSON: bytes(1), authenticatorData: bytes(2), signature: bytes(3), userHandle: bytes(65, 66) } };
  assert.deepEqual(assertionAnswer(cred), { id: "Bw", rawId: "Bw", type: "public-key", response: { clientDataJSON: "AQ", authenticatorData: "Ag", signature: "Aw", userHandle: "QUI" } });
  assert.equal("userHandle" in assertionAnswer({ ...cred, response: { ...cred.response, userHandle: null } }).response, false);
  assert.equal("userHandle" in assertionAnswer({ ...cred, response: { ...cred.response, userHandle: bytes() } }).response, false);
});

test("failures of the browser's passkey call are explained", () => {
  const e = name => passkeyErrorText({ name, message: "raw detail" });
  assert.match(e("NotAllowedError"), /cancelled or timed out/);
  assert.match(e("AbortError"), /cancelled or timed out/);
  assert.match(e("InvalidStateError"), /already has a passkey/);
  assert.match(e("SecurityError"), /address/);
  assert.match(e("NotSupportedError"), /cannot make a passkey/);
  assert.match(e("ConstraintError"), /PIN, fingerprint or face/);
  assert.match(e("Weird"), /raw detail/);
  assert.match(passkeyErrorText(undefined), /could not be used/);
});

test("support is detected from what the browser offers", () => {
  const full = { PublicKeyCredential: function () {}, navigator: { credentials: { create() {}, get() {} } } };
  assert.equal(supported(full), true);
  assert.equal(supported({ navigator: full.navigator }), false);
  assert.equal(supported({ PublicKeyCredential: full.PublicKeyCredential, navigator: {} }), false);
  assert.equal(supported({ PublicKeyCredential: full.PublicKeyCredential, navigator: { credentials: { get() {} } } }), false);
  assert.equal(supported({}), false);
});

test("signing in asks the server, asks the device, then sends the answer back", async () => {
  globalThis.location = { protocol: "https:", host: "chat.example.org" };
  const { signInWithPasskey } = await import("../src/passkeyFlow.js");
  const calls = [];
  const api = {
    loginBegin: async () => { calls.push("begin"); return { session: "S1", options: { publicKey: { challenge: "AQID", userVerification: "required" } } }; },
    loginFinish: async (session, answer) => { calls.push(["finish", session, answer]); return { username: "alice" }; },
  };
  const credentials = { get: async opts => {
    calls.push(["get", [...new Uint8Array(opts.publicKey.challenge)]]);
    return { id: "Bw", rawId: bytes(7), type: "public-key", response: { clientDataJSON: bytes(1), authenticatorData: bytes(2), signature: bytes(3), userHandle: bytes(65) } };
  } };
  const who = await signInWithPasskey(credentials, api);
  assert.equal(who.username, "alice");
  assert.deepEqual(calls[0], "begin");
  assert.deepEqual(calls[1], ["get", [1, 2, 3]]);
  assert.equal(calls[2][1], "S1");
  assert.equal(calls[2][2].response.userHandle, "QQ");

  // A cancelled prompt is a sentence, and nothing is sent to the server.
  const cancelled = { get: async () => { throw Object.assign(new Error("x"), { name: "NotAllowedError" }); } };
  calls.length = 0;
  await assert.rejects(() => signInWithPasskey(cancelled, api), /cancelled or timed out/);
  assert.deepEqual(calls, ["begin"]);
  await assert.rejects(() => signInWithPasskey({ get: async () => null }, api), /No passkey was chosen/);
});
