import { test } from "node:test";
import assert from "node:assert/strict";
import { quietNow, dndActive, levelFor, shouldNotify, pauseNote, pauseUntil } from "../src/notifyRules.js";

const at = (h, m = 0) => new Date(2026, 3, 20, h, m);
const base = { key: "n1::#a", tabVisible: false };

test("quiet hours can cross midnight", () => {
  const q = { enabled: true, start: "22:00", end: "07:00" };
  assert.equal(quietNow(q, at(23)), true);
  assert.equal(quietNow(q, at(3)), true);
  assert.equal(quietNow(q, at(7)), false);
  assert.equal(quietNow(q, at(12)), false);
  assert.equal(quietNow({ ...q, enabled: false }, at(23)), false);
  assert.equal(quietNow({ enabled: true, start: "09:00", end: "17:00" }, at(10)), true);
  assert.equal(quietNow({ enabled: true, start: "bad", end: "17:00" }, at(10)), false);
});

test("a pause lasts until its time", () => {
  const now = at(12);
  assert.equal(dndActive({ dndUntil: now.getTime() + 1000 }, now), true);
  assert.equal(dndActive({ dndUntil: now.getTime() - 1000 }, now), false);
  assert.equal(pauseUntil(2, now), now.getTime() + 7200000);
  assert.equal(new Date(pauseUntil("tomorrow", now)).getHours(), 8);
  assert.equal(new Date(pauseUntil("tomorrow", now)).getDate(), 21);
  assert.match(pauseNote({ dndUntil: at(15, 42).getTime() }, now), /^Paused until 3:42 PM$/);
  assert.match(pauseNote({ quiet: { enabled: true, start: "11:00", end: "13:30" } }, now), /^Quiet hours until 1:30 PM$/);
  assert.equal(pauseNote({}, now), "");
});

test("defaults: channels on mentions, direct messages on everything", () => {
  assert.equal(shouldNotify({ ...base, isDM: false, isMention: false }), false);
  assert.equal(shouldNotify({ ...base, isDM: false, isMention: true }), true);
  assert.equal(shouldNotify({ ...base, isDM: true, isMention: false }), true);
});

test("per-window levels and mute", () => {
  const prefs = { levels: { "n1::#a": "all", "n1::#b": "none", "n1::bob": "mentions" } };
  assert.equal(shouldNotify({ prefs, key: "n1::#a", isDM: false, isMention: false, tabVisible: false }), true);
  assert.equal(shouldNotify({ prefs, key: "n1::#b", isDM: false, isMention: true, tabVisible: false }), false);
  assert.equal(shouldNotify({ prefs, key: "n1::bob", isDM: true, isMention: false, tabVisible: false }), false);
  assert.equal(shouldNotify({ prefs, key: "n1::bob", isDM: true, isMention: true, tabVisible: false }), true);
  assert.equal(shouldNotify({ prefs, key: "n1::#a", isDM: false, isMention: true, muted: true, tabVisible: false }), false);
  assert.equal(levelFor({}, "k", true, false), "all");
  assert.equal(levelFor({ levels: { k: "bogus" } }, "k", false, false), "mentions");
});

test("master switches, visibility and do not disturb", () => {
  assert.equal(shouldNotify({ ...base, prefs: { mentions: false }, isDM: false, isMention: true }), false);
  assert.equal(shouldNotify({ ...base, prefs: { dms: false }, isDM: true, isMention: true }), false);
  assert.equal(shouldNotify({ ...base, tabVisible: true, isDM: true, isMention: true }), false);
  assert.equal(shouldNotify({ ...base, tabVisible: true, prefs: { onlyWhenHidden: false }, isDM: true, isMention: true }), true);
  const now = at(12);
  assert.equal(shouldNotify({ ...base, prefs: { dndUntil: now.getTime() + 5000 }, isDM: true, isMention: true, now }), false);
  assert.equal(shouldNotify({ ...base, prefs: { quiet: { enabled: true, start: "11:00", end: "13:00" } }, isDM: true, isMention: true, now }), false);
});

// The same cases the server runs (internal/push/rules_cases_test.go), so the
// page and the push service cannot drift apart.
import { readFileSync } from "node:fs";
import { keywordHit, effectiveText, netOf } from "../src/notifyRules.js";

const shared = JSON.parse(readFileSync(new URL("../../internal/push/testdata/notify_rules.json", import.meta.url), "utf8"));

test("the shared precedence cases give the same answers as the server", () => {
  assert.ok(shared.length >= 40);
  for (const c of shared) {
    const [h, m] = c.time.split(":").map(Number);
    const prefs = { ...c.prefs };
    const muted = !!(prefs.muted && (prefs.muted[c.net] || []).includes(c.window));
    delete prefs.muted;
    const got = shouldNotify({ prefs, key: `${c.net}::${c.window}`, isDM: c.dm, isMention: c.mention, text: c.text, muted, tabVisible: false, now: at(h, m) });
    assert.equal(got, c.want, c.name);
  }
});

test("keywords: whole words, any case, global plus window", () => {
  const prefs = { keywords: ["Deploy"], windowKeywords: { "n1::#a": ["lunch"] } };
  assert.equal(keywordHit(prefs, "n1::#a", "time to DEPLOY"), true);
  assert.equal(keywordHit(prefs, "n1::#a", "redeployed"), false);
  assert.equal(keywordHit(prefs, "n1::#a", "lunch?"), true);
  assert.equal(keywordHit(prefs, "n1::#b", "lunch?"), false);
  assert.equal(netOf("n1::#a"), "n1");
});

test("the effective result reads in plain words", () => {
  const now = at(12);
  assert.equal(effectiveText({}, "n1::#a", false, false, now), "Only mentions notify you");
  assert.equal(effectiveText({}, "n1::bob", true, false, now), "Every message notifies you");
  assert.equal(effectiveText({}, "n1::#a", false, true, now), "Muted: nothing notifies you");
  assert.equal(effectiveText({ keywords: ["x"] }, "n1::#a", false, false, now), "Only mentions and your keywords notify you");
  assert.equal(effectiveText({ netLevels: { n1: "all" } }, "n1::#a", false, false, now), "Every message notifies you (the network's setting)");
  assert.equal(effectiveText({ netLevels: { n1: "all" }, levels: { "n1::#a": "none" } }, "n1::#a", false, false, now), "Nothing notifies you (set for this one)");
  const quiet = { quiet: { enabled: true, start: "11:00", end: "13:30" } };
  assert.equal(effectiveText(quiet, "n1::#a", false, false, now), "Only mentions notify you. Quiet until 1:30 PM");
  assert.equal(effectiveText({ quiet: { ...quiet.quiet, allowDMs: true } }, "n1::bob", true, false, now), "Every message notifies you. Quiet hours are on, but direct messages still come through");
});

import { setWindowLevel, setNetLevel, setWindowKeywords, setGlobalKeywords, setWindowQuiet } from "../src/notifyRules.js";

test("editing a window's settings adds and removes only that entry", () => {
  let p = setWindowLevel({ mentions: false }, "n1::#a", "all");
  assert.deepEqual(p, { mentions: false, levels: { "n1::#a": "all" } });
  p = setWindowLevel(p, "n1::#b", "none");
  p = setWindowLevel(p, "n1::#a", "");
  assert.deepEqual(p.levels, { "n1::#b": "none" });
  assert.deepEqual(setWindowLevel(p, "n1::#b", "").levels, {});
  assert.equal(setNetLevel({}, "n1", "mentions").netLevels.n1, "mentions");
  assert.deepEqual(setNetLevel({ netLevels: { n1: "all" } }, "n1", "").netLevels, {});
});

test("keywords are trimmed, de-duplicated and capped", () => {
  assert.deepEqual(setWindowKeywords({}, "n1::#a", [" lunch ", "lunch", "", "deploy"]).windowKeywords, { "n1::#a": ["lunch", "deploy"] });
  assert.deepEqual(setWindowKeywords({ windowKeywords: { "n1::#a": ["x"] } }, "n1::#a", [" "]).windowKeywords, {});
  assert.equal(setWindowKeywords({}, "k", Array.from({ length: 40 }, (_, i) => "w" + i)).windowKeywords.k.length, 20);
  assert.deepEqual(setGlobalKeywords({}, ["a", " b ", "a"]).keywords, ["a", "b"]);
});

test("window quiet hours can be set and cleared", () => {
  const q = { enabled: true, start: "09:00", end: "17:00", allowDMs: false };
  const p = setWindowQuiet({}, "n1::#a", q);
  assert.deepEqual(p.windowQuiet, { "n1::#a": q });
  assert.deepEqual(setWindowQuiet(p, "n1::#a", null).windowQuiet, {});
});
