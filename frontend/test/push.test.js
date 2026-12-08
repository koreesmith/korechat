import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPushPrefs, deviceLabel, parseOpenParam, unsupportedReason, urlBase64ToUint8Array } from "../src/pushPrefs.js";

test("the settings sent to the server carry only what it needs", () => {
  const p = buildPushPrefs({ mentions: false, dndUntil: 123, quiet: { enabled: true, start: "21:30", end: "06:00" }, levels: { "n1::#a": "all" }, secret: "x", onlyWhenHidden: true }, { n1: ["#noisy"], n2: [] }, "Europe/Berlin");
  assert.deepEqual(p, {
    mentions: false, dms: true, dndUntil: 123,
    quiet: { enabled: true, start: "21:30", end: "06:00", allowDMs: false },
    levels: { "n1::#a": "all" }, netLevels: {}, keywords: [], windowKeywords: {}, windowQuiet: {},
    muted: { n1: ["#noisy"] }, tz: "Europe/Berlin",
  });
  assert.ok(!("secret" in p) && !("onlyWhenHidden" in p));
});

test("empty settings give the defaults the page uses", () => {
  const p = buildPushPrefs();
  assert.equal(p.mentions, true);
  assert.equal(p.dms, true);
  assert.equal(p.dndUntil, 0);
  assert.equal(p.quiet.enabled, false);
  assert.deepEqual(p.muted, {});
});

test("bad values in the settings do not get through", () => {
  const p = buildPushPrefs({ dndUntil: "soon", levels: "all" }, { n1: ["#a", 5, null] });
  assert.equal(p.dndUntil, 0);
  assert.deepEqual(p.levels, {});
  assert.deepEqual(p.muted, { n1: ["#a"] });
});

test("keywords and per-window quiet hours are cleaned before they are sent", () => {
  const p = buildPushPrefs({
    keywords: [" deploy ", "", 5], netLevels: { n1: "all" },
    windowKeywords: { "n1::#a": ["lunch", " "], "n1::#b": [" "] },
    windowQuiet: { "n1::#a": { enabled: true, start: "09:00", end: "17:00", allowDMs: true }, "n1::#b": { enabled: false } },
  });
  assert.deepEqual(p.keywords, ["deploy", "5"]);
  assert.deepEqual(p.netLevels, { n1: "all" });
  assert.deepEqual(p.windowKeywords, { "n1::#a": ["lunch"] });
  assert.deepEqual(p.windowQuiet, { "n1::#a": { enabled: true, start: "09:00", end: "17:00", allowDMs: true } });
});

test("the application server key is decoded from url safe base64", () => {
  // 65 bytes starting with 0x04, as a VAPID public key does
  const bytes = new Uint8Array(65); bytes[0] = 4; bytes[64] = 255;
  const b64 = Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  assert.deepEqual([...urlBase64ToUint8Array(b64)], [...bytes]);
});

test("devices are labelled by browser and system only", () => {
  assert.equal(deviceLabel("Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0"), "Firefox on Linux");
  assert.equal(deviceLabel("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36"), "Chrome on Android");
  assert.equal(deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605 Version/17 Mobile Safari/604"), "Safari on iOS");
  assert.equal(deviceLabel("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537 Chrome/120 Safari/537 Edg/120"), "Edge on Windows");
  assert.equal(deviceLabel(""), "Browser");
});

test("the reason push cannot work is given plainly, https first", () => {
  const ok = { secure: true, serviceWorker: true, pushManager: true, notification: true };
  assert.equal(unsupportedReason(ok), "");
  assert.match(unsupportedReason({ ...ok, secure: false }), /https/);
  assert.match(unsupportedReason({ ...ok, serviceWorker: false }), /service workers/);
  assert.match(unsupportedReason({ ...ok, pushManager: false, ios: true }), /Home Screen/);
  assert.doesNotMatch(unsupportedReason({ ...ok, pushManager: false }), /Home Screen/);
});

test("a notification click that opens a new tab says which window", () => {
  assert.deepEqual(parseOpenParam("?open=" + encodeURIComponent("net-1\n#go")), { net: "net-1", window: "#go" });
  assert.deepEqual(parseOpenParam("?open=" + encodeURIComponent("net-1\nbob")), { net: "net-1", window: "bob" });
  assert.equal(parseOpenParam(""), null);
  assert.equal(parseOpenParam("?open=nonsense"), null);
  assert.equal(parseOpenParam("?open=" + encodeURIComponent("\n#go")), null);
});
