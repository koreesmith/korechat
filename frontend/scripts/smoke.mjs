// Smoke test: build the app, serve the production bundle, and load it in a
// real browser with the API mocked. Checks that each top-level screen mounts
// without runtime errors. Screenshots go to SMOKE_SHOTS when set.
import { build, preview } from "vite";
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { installFixture, historyPosts, photoUploads, previewRequests, tagLines, savedPosts, historyRequests, logRequests, markerPuts, markAllCalls, avatarShareCalls, passkeyCalls, moveCalls, recheckCalls, ldapSettingsCalls, backupCalls, pushCalls, notifyPrefsPuts, scheduledCalls, sentCommands, sentLines, archiveCursor } from "./fixture.mjs";

const shots = process.env.SMOKE_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

await build({ logLevel: "warn" });
const server = await preview({ preview: { port: 4173, strictPort: true }, logLevel: "warn" });
const base = "http://localhost:4173";

const user = {
  id: "u1", username: "alice", display_name: "Alice", role: "admin", theme: "dark",
};

function mockApi(page, { setupNeeded, authed }) {
  return page.route("**/api/v1/**", route => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "");
    const json = (body, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/setup") return json({ needed: setupNeeded });
    if (path === "/auth/me") return authed ? json(user) : json({ error: "unauthorized" }, 401);
    if (path === "/networks") return json([]);
    return json([]);
  });
}

const scenarios = [
  { name: "login", setupNeeded: false, authed: false, expect: "Sign in to your account" },
  { name: "setup", setupNeeded: true, authed: false, expect: null },
  { name: "chat", fixture: true, expect: "houston" },
];

const browser = await chromium.launch();
let failed = false;
for (const sc of scenarios) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  if (!sc.fixture) await page.routeWebSocket(/\/ws/, ws => ws.close());
  if (sc.fixture) await installFixture(page); else await mockApi(page, sc);
  await page.goto(base);
  try {
    if (sc.expect) await page.getByText(sc.expect).first().waitFor({ timeout: 8000 });
    else await page.waitForFunction(() => document.getElementById("root").innerText.trim().length > 0, null, { timeout: 8000 });
  } catch (e) {
    errors.push(`did not render (${sc.expect || "any content"}): ${e.message.split("\n")[0]}`);
  }
  if (sc.fixture) {
    for (const text of ["Ameth", "Libera.Chat", "korechat", "AmethBot"]) {
      if (!(await page.getByText(text).first().isVisible().catch(() => false))) errors.push(`sidebar is missing "${text}"`);
    }
  }
  if (sc.fixture) {
    const vis = async (t) => page.getByText(t, { exact: true }).first().isVisible().catch(() => false);
    if (await vis("All Unreads")) errors.push("the All Unreads block is back");
    for (const t of ["STARRED", "CHANNELS", "MESSAGES"]) {
      if (await vis(t)) errors.push(`section heading ${t} is back`);
    }
    // The fixture delivers live messages shortly after replay; wait for the count.
    await page.getByTitle(/Show only windows with unread/).filter({ hasText: /\d/ }).waitFor({ timeout: 5000 })
      .catch(() => errors.push("unread count never appeared"));
    // Unread filter keeps unread windows and hides the rest.
    await page.getByTitle(/Show only windows with unread/).click();
    if (!(await vis("opers"))) errors.push("unread filter hid an unread channel (opers)");
    if (await vis("lobby")) errors.push("unread filter kept a read channel (lobby)");
    await page.getByTitle(/Showing unread only/).click();
    if (!(await vis("lobby"))) errors.push("turning the unread filter off did not restore lobby");
    // One footer menu holds settings, admin and sign out.
    await page.getByTitle("Settings, admin, sign out").click();
    for (const t of ["Settings", "Admin panel", "Sign out"]) {
      if (!(await vis(t))) errors.push(`footer menu is missing ${t}`);
    }
  }
  try {
    await page.waitForSelector("#splash", { state: "detached", timeout: 3000 });
  } catch {
    errors.push("loading splash never went away");
  }
  const overlay = await page.$("#kc-error");
  if (overlay) errors.push("error overlay: " + (await overlay.innerText()).slice(0, 300));
  if (shots) await page.screenshot({ path: `${shots}/${sc.name}.png` });
  console.log(`${errors.length ? "FAIL" : "ok  "} ${sc.name}${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}
// Message area: mentions are highlighted, continuation lines show their time
// on hover, and the text size setting changes the message font.
for (const size of ["medium", "large"]) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  await page.addInitScript(v => localStorage.setItem("kc_msg_size", v), size);
  await installFixture(page);
  await page.goto(base);
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    const line = page.getByText("did the mastodon update finish cleanly?");
    await line.waitFor({ timeout: 5000 });
    const px = await line.evaluate(el => getComputedStyle(el.closest("div[style*='line-height']") || el).fontSize);
    const want = size === "large" ? "18px" : "16px";
    if (px !== want) errors.push(`${size}: message font is ${px}, want ${want}`);
    if (size === "medium") {
      const border = await line.evaluate(el => {
        let n = el; while (n && getComputedStyle(n).borderLeftWidth !== "3px") n = n.parentElement;
        return n ? getComputedStyle(n).borderLeftColor : "none";
      });
      if (border === "none" || /rgba\(0, 0, 0, 0\)|transparent/.test(border)) errors.push("a line naming you is not highlighted");
      const quiet = page.getByText("waves at the room");
      await quiet.hover();
      await page.getByText("08:57", { exact: true }).first().waitFor({ timeout: 1500 })
        .catch(() => errors.push("hover did not show a time on a continuation line"));
      await page.getByText("yep, all good here").hover();
      if (await page.getByText("08:57", { exact: true }).first().isVisible().catch(() => false))
        errors.push("hover time is still showing after leaving the line");
    }
  } catch (e) {
    errors.push("message area: " + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} messages (${size})${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Input history: arrow keys recall what was sent in this window, per window,
// from the server, so it survives a reload.
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  await installFixture(page);
  await page.goto(base);
  const box = name => page.getByPlaceholder(new RegExp("Message " + name));
  let step = "";
  // Waits for the window's saved history to come back from the server and be
  // drawn, instead of guessing how long that takes.
  const historyLoaded = (target) => page.waitForResponse(r => r.request().method() === "GET" && r.url().includes("/input-history?") && r.url().includes(encodeURIComponent(target)), { timeout: 8000 });
  const settled = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const until = async (what, cond) => { for (let i = 0; !cond() && i < 100; i++) await page.waitForTimeout(50); if (!cond()) throw new Error("never happened: " + what); };
  const val = async name => { return box(name).inputValue({ timeout: 3000 }); };
  const expectVal = async (name, want, why) => {
    step = why;
    // The page renders a moment after a key press; allow for that.
    let got = await val(name);
    for (let i = 0; got !== want && i < 60; i++) { await page.waitForTimeout(50); got = await val(name); }
    if (got !== want) errors.push(`${why}: got "${got}", want "${want}"`);
  };
  try {
    const first = historyLoaded("#ameth");
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    await box("#ameth").waitFor({ timeout: 5000 });
    await first; await settled(); // the server list arrives after the window opens
    await box("#ameth").click();
    await page.keyboard.press("ArrowUp");
    await expectVal("#ameth", "last thing I typed", "up from the server history");
    await page.keyboard.press("ArrowUp");
    await expectVal("#ameth", "an older line", "up again");
    await page.keyboard.press("ArrowUp");
    await expectVal("#ameth", "an older line", "up at the oldest stays put");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expectVal("#ameth", "", "down past the newest");

    await page.keyboard.type("half typed");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowDown");
    await expectVal("#ameth", "half typed", "the line being typed comes back");
    await box("#ameth").fill("");

    // Another window has its own history.
    await page.getByText("botworks", { exact: true }).first().click();
    await box("#botworks").click();
    await page.keyboard.press("ArrowUp");
    await expectVal("#botworks", "", "a window with no history");

    // Sending adds to history; credentials are not remembered.
    await page.getByText("ameth", { exact: true }).first().click();
    await box("#ameth").fill("brand new line");
    await page.keyboard.press("Enter");
    await box("#ameth").fill("/msg NickServ identify hunter2");
    await page.keyboard.press("Enter");
    await until("the sent line is saved", () => historyPosts.some(p => p.text === "brand new line"));
    await settled();
    // The command opened a NickServ window; go back to the channel.
    await page.getByText("ameth", { exact: true }).first().click();
    await box("#ameth").click();
    await page.keyboard.press("ArrowUp");
    await expectVal("#ameth", "brand new line", "newest sent line, skipping the credential");
    if (historyPosts.some(p => /hunter2/.test(p.text))) errors.push("a credential was sent to the history API");

    // A reload (a new session) still has it.
    const again = historyLoaded("#ameth");
    await page.reload();
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    await box("#ameth").waitFor({ timeout: 5000 });
    await again; await settled();
    await box("#ameth").click();
    await page.keyboard.press("ArrowUp");
    await expectVal("#ameth", "brand new line", "history after a reload");
  } catch (e) {
    errors.push(`input history (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} input history${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Input box: grows with the text, Shift+Enter adds a line, arrows stay in
// the text on later lines, and several lines are confirmed before sending.
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  await installFixture(page);
  await page.goto(base);
  let step = "";
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    const box = page.getByPlaceholder(/Message #ameth/);
    await box.waitFor({ timeout: 5000 });
    await page.waitForTimeout(400);
    const h = () => box.evaluate(el => el.getBoundingClientRect().height);
    await box.click();
    const h1 = await h();
    step = "grow"; 
    for (const t of ["one", "two", "three", "four"]) { await page.keyboard.type(t); await page.keyboard.press("Shift+Enter"); }
    const h4 = await h();
    if (!(h4 > h1 + 40)) errors.push(`box did not grow: ${h1} -> ${h4}`);
    for (let i = 0; i < 20; i++) { await page.keyboard.type("more"); await page.keyboard.press("Shift+Enter"); }
    const hMax = await h();
    if (hMax > 200) errors.push(`box grew past eight lines: ${hMax}`);
    if (await box.evaluate(el => el.scrollHeight <= el.clientHeight)) errors.push("tall text does not scroll");

    step = "arrows stay in text";
    await box.fill("first\nsecond");
    await page.keyboard.press("ArrowUp"); // from the last line: moves the caret, not history
    const v1 = await box.inputValue();
    if (v1 !== "first\nsecond") errors.push(`arrow up replaced multi-line text: "${v1}"`);

    step = "confirm";
    const before = historyPosts.length;
    await box.fill("alpha\nbeta\n/quit now");
    await page.keyboard.press("Enter");
    await page.getByText(/will run as a command/).waitFor({ timeout: 3000 });
    if (historyPosts.length !== before) errors.push("lines were sent before confirming");
    await page.getByRole("button", { name: /Keep editing/ }).click();
    if ((await box.inputValue()) !== "alpha\nbeta\n/quit now") errors.push("keep editing lost the text");
    await box.fill("alpha\nbeta");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: /Send 2 messages/ }).click();
    await page.waitForTimeout(300);
    const sent = historyPosts.slice(before).map(p => p.text);
    if (sent.join("|") !== "alpha|beta") errors.push(`sent ${JSON.stringify(sent)}`);
    if ((await box.inputValue()) !== "") errors.push("box not cleared after sending");
    if ((await h()) > h1 + 4) errors.push("box did not shrink after sending");

    step = "single line";
    const n = historyPosts.length;
    await box.fill("just one");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(200);
    if (historyPosts.length !== n + 1 || historyPosts.at(-1).text !== "just one") errors.push("single line needed a confirmation");
  } catch (e) {
    errors.push(`input box (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} input box${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Querying a nick that is not online: the window opens, and says so.
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  await installFixture(page);
  await page.goto(base);
  let step = "";
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    const here = page.getByPlaceholder(/Message #ameth/);
    await here.waitFor({ timeout: 5000 });
    await page.waitForTimeout(500);

    step = "query a nick that is not online";
    await here.fill("/query ghost");
    await page.keyboard.press("Enter");
    await page.getByPlaceholder(/Message ghost/).waitFor({ timeout: 3000 });
    await page.getByText(/ghost is not online right now/).waitFor({ timeout: 3000 });

    step = "message to a nick that left";
    await page.getByPlaceholder(/Message ghost/).fill("hello?");
    await page.keyboard.press("Enter");
    await page.getByText(/ghost is not online, so your message was not delivered/).waitFor({ timeout: 3000 });

    step = "query a nick that is online";
    await page.getByPlaceholder(/Message ghost/).fill("/query alice");
    await page.keyboard.press("Enter");
    await page.getByPlaceholder(/Message alice/).waitFor({ timeout: 3000 });
    await page.waitForTimeout(600);
    if (await page.getByText(/alice is not online/).count()) errors.push("said alice was offline");

    step = "from the member list";
    await page.getByText("ameth", { exact: true }).first().click();
    await page.getByText(/^Voiced/).locator("xpath=following::span[normalize-space(text())='bob'][1]").click();
    await page.getByText("Send Message").click();
    await page.getByPlaceholder(/Message bob/).waitFor({ timeout: 3000 });
    await page.waitForTimeout(600);
    if (await page.getByText(/bob is not online/).count()) errors.push("said bob was offline");
  } catch (e) {
    errors.push(`not online notice (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} not-online notice${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Scrolling up loads older history a page at a time, keeps the reading
// position, and stops at the start.
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  await installFixture(page);
  await page.goto(base);
  let step = "";
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    step = "first page";
    await page.getByText("archive line 349", { exact: true }).waitFor({ timeout: 5000 });
    await page.getByText("archive line 200", { exact: true }).waitFor({ timeout: 3000 });
    if (await page.getByText("archive line 150", { exact: true }).count()) errors.push("loaded more than the first page");

    const pane = await page.getByText("archive line 200", { exact: true }).evaluateHandle(el => {
      for (let n = el.parentElement; n; n = n.parentElement) if (getComputedStyle(n).overflowY === "auto") return n;
    });
    const topOf = async () => page.getByText("archive line 200", { exact: true }).evaluate(el => el.getBoundingClientRect().top);

    step = "scroll up";
    // Park the anchor message near the top of the pane, then scroll up.
    await pane.evaluate((p) => { const a = [...p.querySelectorAll("*")].find(e => e.textContent === "archive line 200"); p.scrollTop = a.offsetTop - 200; });
    await page.waitForTimeout(150);
    const before = await topOf();
    await pane.evaluate(p => { p.scrollTop = 100; });
    await page.getByText("archive line 150", { exact: true }).waitFor({ timeout: 3000 });
    await page.waitForTimeout(300);
    const moved = await pane.evaluate(p => p.scrollTop);
    if (moved < 500) errors.push(`scroll position not held after loading older messages (scrollTop ${moved})`);
    if (!(await page.getByText("archive line 199", { exact: true }).count())) errors.push("second page missing");

    step = "walk to the start";
    for (let i = 0; i < 6; i++) {
      await pane.evaluate(p => { p.scrollTop = 0; });
      await page.waitForTimeout(350);
      if (await page.getByText("This is the start of the saved history").count()) break;
    }
    if (!(await page.getByText("This is the start of the saved history").count())) errors.push("never reached the start");
    if (!(await page.getByText("archive line 0", { exact: true }).count())) errors.push("oldest line missing");
    const withBefore = historyRequests.filter(r => r.before).map(r => r.before);
    if (new Set(withBefore).size !== withBefore.length) errors.push(`same page requested twice: ${withBefore}`);
    if (historyRequests.some(r => r.offset !== undefined)) errors.push("an OFFSET was requested");
  } catch (e) {
    errors.push(`scroll-up (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} scroll-up history${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Search: friendly results, shortcuts, mentions, advanced mode, and jumping
// to a result and back to the latest.
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  await installFixture(page);
  await page.goto(base);
  let step = "";
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    await page.getByText("archive line 349", { exact: true }).waitFor({ timeout: 5000 });

    step = "open";
    await page.keyboard.press("Control+Shift+F");
    const box = page.getByPlaceholder(/Search your conversations/);
    await box.waitFor({ timeout: 3000 });
    if (!(await page.getByText(/Type to search everything saved/).count())) errors.push("no help text before searching");

    step = "plain words, grouped, friendly";
    await box.fill("mastodon");
    await page.getByText("2 results").waitFor({ timeout: 3000 });
    if (!(await page.getByText("Direct messages with bob").count())) errors.push("DM group not labelled in plain words");
    if (!(await page.getByText(/Yesterday|Today|Friday|Saturday|Sunday|Monday|Tuesday|Wednesday|Thursday/).count())) errors.push("no friendly time");
    if (await page.getByText(/PRIVMSG/).count()) errors.push("raw type shown in normal mode");

    step = "shortcuts";
    await box.fill("mastodon from:kavey");
    await page.getByText("1 result", { exact: true }).waitFor({ timeout: 3000 });
    if (!(await page.getByText("from kavey").count())) errors.push("shortcut chip missing");
    await box.fill("mastodon on:nowhere");
    await page.getByText(/No network matches/).waitFor({ timeout: 3000 });

    step = "mentions view";
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+Shift+M");
    await page.getByText("Mentions of you, newest first").waitFor({ timeout: 3000 });
    await page.getByText("1 result", { exact: true }).waitFor({ timeout: 3000 });
    if (!(await page.getByText(/did the mastodon update finish/).count())) errors.push("the mention is not listed");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+Shift+F");
    await box.waitFor({ timeout: 3000 });

    step = "mentions and activity";
    await box.fill("");
    await page.getByLabel("Mentions of me").waitFor().catch(() => {});
    await page.getByText("Mentions of me").click();
    await page.getByText("1 result", { exact: true }).waitFor({ timeout: 3000 });
    await page.getByText("Mentions of me").click();
    await box.fill("alice");
    await page.getByText(/No messages found/).waitFor({ timeout: 3000 });
    await page.getByText("Include joins and leaves").click();
    await page.getByText("1 result", { exact: true }).waitFor({ timeout: 3000 });
    if (!(await page.getByText("joined", { exact: true }).count())) errors.push("activity row not described");
    await page.getByText("Include joins and leaves").click();

    step = "advanced";
    await box.fill("mastodon");
    await page.getByText("Advanced").click();
    await page.getByText(/msgid men1/).waitFor({ timeout: 3000 });
    if (!(await page.getByText(/PRIVMSG ·/).count())) errors.push("raw type missing in advanced mode");
    await page.getByText("Advanced").click();

    step = "jump to a result";
    await box.fill("archive line 20");
    await page.getByText(/11 results/).waitFor({ timeout: 3000 });
    await page.locator('[data-result="21"]').click();
    await page.getByText("Viewing older messages").waitFor({ timeout: 4000 });
    const target = page.locator('[data-mid="arch20"]');
    await target.waitFor({ timeout: 3000 });
    const top = await target.evaluate(el => el.getBoundingClientRect().top);
    if (top < 60 || top > 800) errors.push(`result not scrolled into view (top ${top})`);
    if (await page.getByText("archive line 349", { exact: true }).count()) errors.push("live end shown while viewing older messages");

    step = "back to the latest";
    await page.getByRole("button", { name: "Jump to latest" }).click();
    await page.getByText("archive line 349", { exact: true }).waitFor({ timeout: 4000 });
    if (await page.getByText("Viewing older messages").count()) errors.push("banner stayed after jumping to latest");
  } catch (e) {
    errors.push(`search (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} search${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Pictures published by other IRC users (IRCv3 metadata) and the privacy switch.
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  await installFixture(page);
  await page.goto(base);
  let step = "";
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    step = "shown";
    await page.locator('img[src$="https%3A%2F%2Favatars.test%2Fbob.png"]').first().waitFor({ timeout: 5000 });   // from the bouncer
    await page.locator('img[src$="https%3A%2F%2Favatars.test%2Falice.png"]').first().waitFor({ timeout: 5000 }); // from a live line
    if (await page.locator('img[src*="url=http%3A"], img[src*="avatars.test"][src^="http://avatars"]').count()) errors.push("a non-https picture was loaded");

    step = "switched off";
    await page.getByTitle("Settings, admin, sign out").click();
    await page.getByText("Settings", { exact: true }).click();
    await page.getByText("Appearance", { exact: true }).click();
    await page.getByText("Show pictures from other IRC users").waitFor({ timeout: 3000 });
    await page.getByRole("button", { name: "ON" }).last().click();
    await page.getByRole("button", { name: "OFF" }).last().waitFor({ timeout: 2000 });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    if (await page.locator('img[src*="avatars.test"]').count()) errors.push("pictures stayed visible with the switch off");
  } catch (e) {
    errors.push(`avatars (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} avatars${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Profile cards: opened from the member list, filled from WHOIS.
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  await installFixture(page);
  await page.goto(base);
  let step = "";
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    await page.getByText(/^Voiced/).waitFor({ timeout: 5000 });

    step = "open for a person";
    const member = (n) => page.locator("xpath=//span[normalize-space(text())='" + n + "']").last();
    await member("alice").click();
    await page.getByText("View profile").click();
    const card = page.getByRole("dialog", { name: "Profile of alice" });
    await card.waitFor({ timeout: 3000 });
    await card.getByText("Alice Example").waitFor({ timeout: 3000 });
    await card.getByText("alice_acct").waitFor({ timeout: 2000 });
    await card.getByText("out for lunch").waitFor({ timeout: 2000 });
    await card.getByText("Idle for 2 hours 10 minutes").or(card.getByText("Away")).first().waitFor({ timeout: 2000 });
    await card.getByText("Encrypted").waitFor({ timeout: 2000 });
    await card.getByRole("button", { name: "#ameth" }).waitFor({ timeout: 2000 });
    if (await page.getByText(/WHOIS list|End of whois|end of whois/).count()) errors.push("whois text leaked into a window");

    step = "message from the card";
    await card.getByRole("button", { name: "Message", exact: true }).click();
    await page.getByPlaceholder(/Message alice/).waitFor({ timeout: 3000 });

    step = "someone who is not there";
    await page.getByText("ameth", { exact: true }).first().click();
    await member("ghost").click();
    await page.getByText("View profile").click();
    await page.getByText(/no one called ghost/).waitFor({ timeout: 3000 });
    await page.keyboard.press("Escape");
    if (await page.getByRole("dialog", { name: "Profile of ghost" }).count()) errors.push("card did not close on Escape");
  } catch (e) {
    errors.push(`profile card (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} profile card${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Read markers: unread from the bouncer, the NEW divider, jumping to the first
// unread line, saving how far was read, and marking everything read.
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  markerPuts.length = 0; markAllCalls.length = 0;
  await installFixture(page, { unread: [
    { network_id: "n1", target: "#ameth", name: "#ameth", count: 10, mentions: 2, first_cursor: archiveCursor(340) },
    { network_id: "n1", target: "zed", name: "Zed", count: 1, mentions: 0, first_cursor: "1.1" },
  ] });
  await page.goto(base);
  let step = "";
  try {
    step = "counts from the bouncer";
    // The page may open on #ameth by itself, and the window on screen counts as read.
    await page.getByText("korechat", { exact: true }).first().click({ timeout: 8000 });
    await page.getByText("Zed", { exact: true }).first().waitFor({ timeout: 6000 }); // a direct message window made from an unread count
    await page.waitForFunction(() => /\b(1[1-9]|[2-9][0-9])\b/.test(document.body.innerText.slice(0, 80)), null, { timeout: 12000 }); // the unread total in the sidebar header

    step = "banner and divider";
    await page.getByText("ameth", { exact: true }).first().click();
    await page.getByText(/10 new messages since/).waitFor({ timeout: 5000 });
    await page.locator("#kc-unread-divider").waitFor({ timeout: 3000 });
    const before = await page.locator('[data-mid="arch340"]').evaluate(el => el.getBoundingClientRect().top);
    const divTop = await page.locator("#kc-unread-divider").evaluate(el => el.getBoundingClientRect().top);
    if (!(divTop < before)) errors.push("the NEW divider is not above the first unread line");

    step = "saved how far was read";
    await page.waitForTimeout(1800);
    if (!markerPuts.some(m => m.network_id === "n1" && m.target === "#ameth" && m.time)) errors.push("no read marker was saved: " + JSON.stringify(markerPuts));

    step = "jump";
    await page.getByRole("button", { name: "Jump to first unread" }).click();
    await page.waitForTimeout(300);
    const top = await page.locator("#kc-unread-divider").evaluate(el => el.getBoundingClientRect().top);
    if (top < 40 || top > 400) errors.push(`the divider was not brought into view (top ${top})`);

    step = "dismiss";
    await page.getByRole("button", { name: "Dismiss" }).click();
    if (await page.getByText(/new messages since/).count()) errors.push("banner stayed after dismissing");

    step = "mark all";
    await page.keyboard.press("Shift+Escape");
    await page.waitForTimeout(300);
    if (!markAllCalls.length) errors.push("Shift+Esc did not mark everything read");
  } catch (e) {
    errors.push(`read markers (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} read markers${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// The interface font is served by the app itself.
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  const fontFiles = [];
  page.on("response", r => { if (/\.woff2(\?|$)/.test(r.url())) fontFiles.push(r.status()); });
  page.on("pageerror", e => errors.push(String(e)));
  await installFixture(page);
  await page.goto(base);
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    const loaded = await page.evaluate(async () => { await document.fonts.ready; return [...document.fonts].filter(f => f.family.replace(/"/g, "") === "Inter var" && f.status === "loaded").length; });
    if (!loaded) errors.push("Inter did not load from the app");
    if (!fontFiles.length || fontFiles.some(s => s !== 200)) errors.push("font file requests: " + JSON.stringify(fontFiles));
  } catch (e) {
    errors.push("fonts: " + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} fonts${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Notification controls: pausing, quiet hours and a level for one window.
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  await installFixture(page);
  await page.goto(base);
  let step = "";
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });

    step = "the Notifications screen for one channel";
    await page.getByText("ameth", { exact: true }).first().click({ button: "right" });
    await page.getByText("Notifications…", { exact: true }).click();
    const dlg = page.getByRole("dialog", { name: "Notifications" });
    await dlg.waitFor({ timeout: 2000 });
    const eff = () => dlg.getByTestId("notify-effective").innerText();
    if (!/Only mentions notify you/.test(await eff())) errors.push("default text: " + (await eff()));
    await dlg.getByLabel("Everything").check();
    if (!/Every message notifies you \(set for this one\)/.test(await eff())) errors.push("everything text: " + (await eff()));
    await dlg.getByLabel("Mentions and keywords only").check();
    await dlg.getByLabel("Add a keyword").fill("lunch");
    await dlg.getByLabel("Add a keyword").press("Enter");
    if (!/mentions and your keywords/.test(await eff())) errors.push("keyword text: " + (await eff()));
    await dlg.getByLabel(/^Quiet hours for this channel/).check();
    await dlg.getByLabel("Quiet hours start").waitFor({ timeout: 2000 });
    await dlg.getByLabel("Nothing (muted)").check();
    if (!/Nothing notifies you/.test(await eff())) errors.push("nothing text: " + (await eff()));
    await dlg.getByRole("button", { name: "Close" }).click();
    await dlg.waitFor({ state: "hidden", timeout: 2000 });
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("kc_notif_prefs") || "{}"));
    if (saved.levels?.["n1::#ameth"] !== "none") errors.push("level not saved: " + JSON.stringify(saved));
    if (saved.windowKeywords?.["n1::#ameth"]?.[0] !== "lunch") errors.push("keyword not saved: " + JSON.stringify(saved));
    if (!saved.windowQuiet?.["n1::#ameth"]?.enabled) errors.push("window quiet hours not saved: " + JSON.stringify(saved));
    await page.waitForTimeout(1200);
    if (!notifyPrefsPuts.some(p => p.levels?.["n1::#ameth"] === "none")) errors.push("the settings were not sent to the server");

    step = "a network default";
    await page.getByText("Undernet").first().click({ button: "right", timeout: 5000 });
    await page.getByText("Notifications…", { exact: true }).click();
    const ndlg = page.getByRole("dialog", { name: "Notifications" });
    await ndlg.getByLabel("Everything").check();
    if (!/Every message on this network/.test(await ndlg.getByTestId("notify-effective").innerText())) errors.push("network text");
    await ndlg.getByRole("button", { name: "Close" }).click();
    const savedNet = await page.evaluate(() => JSON.parse(localStorage.getItem("kc_notif_prefs") || "{}"));
    if (savedNet.netLevels?.n3 !== "all") errors.push("network level not saved: " + JSON.stringify(savedNet));

    step = "pause";
    await page.getByTitle("Settings, admin, sign out").click();
    await page.getByText("Settings", { exact: true }).click();
    await page.getByText("Notifications", { exact: true }).click();
    await page.getByText("Pause notifications").waitFor({ timeout: 3000 });
    await page.getByRole("button", { name: "1 hour" }).click();
    await page.getByText(/^Paused until/).waitFor({ timeout: 2000 });
    await page.getByRole("button", { name: "Resume now" }).click();
    await page.getByText(/Notifications are on/).waitFor({ timeout: 2000 });

    step = "quiet hours";
    await page.getByText("Quiet hours", { exact: true }).locator("xpath=../following-sibling::button").click();
    await page.getByLabel("Quiet hours start").waitFor({ timeout: 2000 });
  } catch (e) {
    errors.push(`notifications (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} notification controls${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Typing history for services: off means nothing is kept, on keeps a hidden form.
for (const on of [false, true]) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  if (on) await page.addInitScript(() => localStorage.setItem("kc_remember_services", "1"));
  historyPosts.length = 0;
  await installFixture(page);
  await page.goto(base);
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    const input = page.getByPlaceholder(/Message #ameth/);
    await input.waitFor();
    await input.fill("/ns identify hunter2");
    await input.press("Enter");
    // The services command goes to the server and its answer shows in the
    // status window, so go back to the channel.
    await page.getByText("ameth", { exact: true }).first().click();
    await input.waitFor();
    await input.fill("ordinary line");
    await input.press("Enter");
    await page.waitForTimeout(400);
    const texts = historyPosts.map(p => p.text);
    if (texts.some(t => t.includes("hunter2"))) errors.push("a password was sent to the history: " + JSON.stringify(texts));
    if (!texts.includes("ordinary line")) errors.push("an ordinary line was not kept");
    if (on && !texts.includes("/ns identify [hidden]")) errors.push("the hidden form was not kept: " + JSON.stringify(texts));
    if (!on && texts.some(t => t.includes("identify"))) errors.push("a services line was kept while the setting is off");
    // Recall: the up arrow shows the hidden form only when opted in.
    await input.press("ArrowUp");
    await input.press("ArrowUp");
    const shown = await input.inputValue();
    if (shown.includes("hunter2")) errors.push("the password came back with the up arrow");
    if (on && shown !== "/ns identify [hidden]") errors.push(`up arrow showed "${shown}"`);
  } catch (e) {
    errors.push("services history: " + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} services history (${on ? "on" : "off"})${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Emoji: the picker, and :shortcode: completion while typing.
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  await installFixture(page);
  await page.goto(base);
  let step = "";
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    const input = page.getByPlaceholder(/Message #ameth/);
    await input.waitFor();

    step = "picker";
    await page.getByRole("button", { name: "Emoji" }).click();
    const dialog = page.getByRole("dialog", { name: "Emoji" });
    await dialog.getByPlaceholder("Search emoji").fill("tada");
    await dialog.getByRole("button", { name: "🎉" }).first().click({ timeout: 8000 });
    if (!(await input.inputValue()).includes("🎉")) errors.push("the picked emoji was not inserted: " + (await input.inputValue()));
    await dialog.getByPlaceholder("Search emoji").fill("");
    await page.keyboard.press("Escape");

    step = "completion";
    await input.fill("");
    await input.focus();
    await page.keyboard.type("great :smil");
    await page.getByRole("listbox", { name: "Emoji suggestions" }).waitFor({ timeout: 8000 });
    await page.keyboard.press("Enter");
    const v = await input.inputValue();
    if (!/^great \p{Extended_Pictographic}/u.test(v)) errors.push(`completion did not insert an emoji: "${v}"`);
    if (v.includes(":smil")) errors.push("the typed query was left behind: " + v);

    step = "not for times";
    await input.fill("");
    await page.keyboard.type("see you at 10:30");
    await page.waitForTimeout(300);
    if (await page.getByRole("listbox", { name: "Emoji suggestions" }).count()) errors.push("suggestions appeared inside a time");
  } catch (e) {
    errors.push(`emoji (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} emoji${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Formatting: codes in received messages are shown, and the toolbar wraps a selection.
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  await installFixture(page);
  await page.goto(base);
  let step = "";
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    step = "received";
    const bold = page.getByText("bold words", { exact: true });
    await bold.waitFor({ timeout: 5000 });
    if ((await bold.evaluate(el => getComputedStyle(el).fontWeight)) < 600) errors.push("bold text is not bold");
    if ((await page.getByText("italic words", { exact: true }).evaluate(el => getComputedStyle(el).fontStyle)) !== "italic") errors.push("italic text is not italic");
    const red = await page.getByText("red words", { exact: true }).evaluate(el => getComputedStyle(el).color);
    if (red !== "rgb(255, 0, 0)") errors.push("coloured text is " + red);
    if (await page.getByText(/\u0002|\u0003/).count()) errors.push("raw control characters are visible");

    step = "toolbar";
    const input = page.getByPlaceholder(/Message #ameth/);
    const B = "\u2062", I = "\u2063";
    const value = () => input.inputValue();
    const boldBtn = page.getByRole("button", { name: "Bold (Ctrl+B)" });
    if (await page.getByRole("button", { name: "Code", exact: true }).count()) errors.push("the backtick Code button is still there");
    // one toolbar, above the box, holds every button; only Send is at the end of the box
    const rows = await page.evaluate(() => {
      const tools = document.querySelector(".kc-tools").getBoundingClientRect();
      const box = document.querySelector("textarea").getBoundingClientRect();
      const names = [...document.querySelectorAll(".kc-tools button")].map(b => b.getAttribute("aria-label"));
      const inBox = [...document.querySelectorAll(".kc-inputbar button")].filter(b => !b.closest(".kc-tools")).map(b => b.getAttribute("aria-label"));
      return { above: tools.bottom <= box.top, names, inBox };
    });
    if (!rows.above) errors.push("the toolbar is not above the box");
    for (const n of ["Bold (Ctrl+B)", "Italic (Ctrl+I)", "Strikethrough", "Emoji", "Upload photo", "Paste code block"]) if (!rows.names.includes(n)) errors.push("toolbar lacks " + n);
    if (rows.inBox.some(n => n !== "Send message")) errors.push("buttons left in the box: " + rows.inBox.join(", "));

    // a switch: press, type, press again, and nothing shows but the pressed look
    await input.fill("");
    await input.focus();
    await boldBtn.click();
    if ((await boldBtn.getAttribute("aria-pressed")) !== "true") errors.push("bold does not look on after pressing it");
    await page.keyboard.type("loud");
    await boldBtn.click();
    if ((await boldBtn.getAttribute("aria-pressed")) !== "false") errors.push("bold does not look off after pressing it again");
    await page.keyboard.type(" quiet");
    if ((await value()) !== B + "loud" + B + " quiet") errors.push("typing with bold on gave: " + JSON.stringify(await value()));
    if (/[*_~`]/.test(await value())) errors.push("visible markup in the box");

    // a selection
    await input.fill("make this loud");
    await input.evaluate(el => { el.focus(); el.setSelectionRange(5, 9); });
    await page.getByRole("button", { name: "Italic (Ctrl+I)" }).click();
    if ((await value()) !== "make " + I + "this" + I + " loud") errors.push("italic on a selection gave: " + JSON.stringify(await value()));
    await page.keyboard.press("Control+b");
    if (!(await value()).includes(B)) errors.push("Ctrl+B did nothing");

    // backspace passes over what cannot be seen
    await input.fill("ab" + B);
    await input.evaluate(el => { el.focus(); el.setSelectionRange(3, 3); });
    await page.keyboard.press("Backspace");
    if ((await value()) !== "a") errors.push("backspace over a hidden character gave: " + JSON.stringify(await value()));

    // what is sent has the codes, not the hidden characters
    sentLines.length = 0;
    await input.fill("");
    await input.focus();
    await boldBtn.click();
    await page.keyboard.type("hello");
    await boldBtn.click();
    await page.keyboard.type(" there");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    if (!sentLines.some(l => l === "\x02hello\x02 there")) errors.push("sent: " + JSON.stringify(sentLines));
    await input.fill(B + I);
    await input.press("Enter");
    await page.waitForTimeout(200);
    if (sentLines.length !== 1) errors.push("a line with only hidden characters was sent: " + JSON.stringify(sentLines));
  } catch (e) {
    errors.push(`formatting (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} formatting${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Pasting a picture: it waits for a look, then uploads on Send. Other files are explained.
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  photoUploads.length = 0;
  await installFixture(page);
  await page.goto(base);
  let step = "";
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    const input = page.getByPlaceholder(/Message #ameth/);
    await input.waitFor();
    const paste = (name, type) => input.evaluate((el, [n, t]) => {
      const bytes = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), c => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], n, { type: t }));
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    }, [name, type]);

    step = "not a picture";
    await paste("notes.pdf", "application/pdf");
    await page.getByText(/Only pictures can be sent/).waitFor({ timeout: 5000 });
    if (photoUploads.length) errors.push("a pdf was uploaded");

    step = "preview";
    await paste("shot.png", "image/png");
    await page.getByText("shot.png").waitFor({ timeout: 5000 });
    if (photoUploads.length) errors.push("the picture was uploaded before Send");

    step = "cancel";
    await page.getByRole("button", { name: "Cancel" }).click();
    if (await page.getByText("shot.png").count()) errors.push("preview stayed after Cancel");

    step = "send";
    await paste("shot.png", "image/png");
    await page.getByText("shot.png").waitFor({ timeout: 5000 });
    await page.getByRole("button", { name: "Send", exact: true }).click();
    for (let i = 0; i < 60 && !photoUploads.length; i++) await page.waitForTimeout(50);
    if (photoUploads.length !== 1) errors.push(`expected one upload, saw ${photoUploads.length}`);
    else if (!/multipart\/form-data/.test(photoUploads[0])) errors.push("upload was not multipart: " + photoUploads[0]);
  } catch (e) {
    errors.push(`paste upload (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} paste upload${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Link previews: a card for an ordinary link, fetched through the server, off by switch.
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  previewRequests.length = 0;
  await installFixture(page);
  await page.goto(base);
  let step = "";
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    step = "card";
    const card = page.getByTestId("link-preview").first();
    await card.waitFor({ timeout: 8000 });
    const text = await card.innerText();
    if (!/Big news today/.test(text) || !/short description/.test(text)) errors.push("card text: " + text);
    if ((await card.getAttribute("href")) !== "https://news.test/story/42") errors.push("card link is wrong");
    await card.locator("img").waitFor({ timeout: 5000 });
    const src = await card.locator("img").getAttribute("src");
    if (!/\/api\/v1\/preview\/image\?url=https%3A%2F%2Fnews\.test%2Flead\.png$/.test(src)) errors.push("the card picture bypassed the server: " + src);
    if (await page.getByTestId("link-preview").count() !== 1) errors.push("a card appeared for a link that has nothing to show");

    step = "switched off";
    await page.getByTitle("Settings, admin, sign out").click();
    await page.getByText("Settings", { exact: true }).click();
    await page.getByText("Appearance", { exact: true }).click();
    await page.getByText("Show previews and load pictures through the server").waitFor({ timeout: 3000 });
    await page.getByText("Show previews and load pictures through the server").locator("xpath=../..").getByRole("button").click();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    await page.reload();
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    await page.getByText("worth a read").first().waitFor({ timeout: 5000 });
    await page.waitForTimeout(500);
    if (await page.getByTestId("link-preview").count()) errors.push("a card appeared with previews off");
  } catch (e) {
    errors.push(`link previews (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} link previews${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Reactions: loaded ones show, adding sends a tag and counts once echoed, clicking again takes it back.
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  tagLines.length = 0;
  await installFixture(page);
  await page.goto(base);
  let step = "";
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    const group = page.getByRole("group", { name: "Reactions" });
    step = "loaded";
    await group.getByRole("button", { name: /🎉/ }).waitFor({ timeout: 8000 });
    if ((await group.getByRole("button").count()) !== 1) errors.push("expected one reaction chip");

    step = "add";
    const row = page.locator('[data-mid="story1"]');
    await row.hover();
    await page.getByRole("button", { name: "React with 👍" }).click();
    await group.getByRole("button", { name: /👍/ }).waitFor({ timeout: 5000 });
    const sent = tagLines.at(-1) || "";
    if (!/^@\+draft\/react=👍;\+draft\/reply=story1 TAGMSG #ameth$/.test(sent)) errors.push("sent: " + sent);

    step = "join an existing one";
    await group.getByRole("button", { name: /🎉/ }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('[aria-label="Reactions"] button')].find(b => b.textContent.includes("🎉"))?.textContent.includes("2"), null, { timeout: 5000 });

    step = "take back";
    await group.getByRole("button", { name: /👍/ }).click();
    await page.waitForFunction(() => ![...document.querySelectorAll('[aria-label="Reactions"] button')].some(b => b.textContent.includes("👍")), null, { timeout: 5000 });
    if (!/\+draft\/unreact=👍;\+draft\/reply=story1 TAGMSG #ameth$/.test(tagLines.at(-1) || "")) errors.push("unreact not sent: " + tagLines.at(-1));
  } catch (e) {
    errors.push(`reactions (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} reactions${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// /caps shows what the server offered and agreed to; a server without
// message-tags is told apart, and reactions say they were not sent.
{
  const errors = [];
  let step = "";
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on("pageerror", e => errors.push(String(e)));
  tagLines.length = 0;
  await installFixture(page);
  await page.goto(base);
  try {
    step = "caps command";
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    const box = page.getByPlaceholder(/Message #ameth/);
    await box.waitFor({ timeout: 8000 });
    await box.fill("/caps");
    await box.press("Enter");
    await page.getByText(/The server offered 6 capabilities; 3 enabled/).waitFor({ timeout: 4000 });
    for (const t of [/Enabled: draft\/message-redaction, echo-message, message-tags/, /Offered but not used by KoreChat: draft\/chathistory, sasl=PLAIN,EXTERNAL, some-vendor-cap/, /message-tags is enabled/]) {
      if (!(await page.getByText(t).count())) errors.push("/caps does not say " + t);
    }
    if (await page.getByText(/not sent to anyone/).count()) errors.push("a warning appeared although message-tags is enabled");

    step = "viewport command";
    await box.fill("/viewport");
    await box.press("Enter");
    await page.getByText(/^window: 1280 x 900, screen: /).waitFor({ timeout: 4000 });
    await page.getByText(/^safe areas: top 0, bottom 0/).waitFor({ timeout: 2000 });
    await page.getByText(/^message box: top \d+/).waitFor({ timeout: 2000 });

    step = "reaction still sent";
    const row = page.locator('[data-mid="story1"]');
    await row.hover();
    await page.getByRole("button", { name: "React with 👍" }).click();
    await page.waitForFunction(() => document.body.innerText.includes("👍"), null, { timeout: 4000 });
    if (!/TAGMSG #ameth$/.test(tagLines.at(-1) || "")) errors.push("the reaction was not sent: " + tagLines.at(-1));
    if (await page.getByText(/not sent to anyone/).count()) errors.push("a warning appeared although message-tags is enabled");
  } catch (e) {
    errors.push(`caps (${step}): ` + e.message.split("\n")[0]);
  }
  await page.close();

  const bare = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  bare.on("pageerror", e => errors.push(String(e)));
  await installFixture(bare, { caps: "echo-message", offered: "echo-message" });
  await bare.goto(base);
  try {
    step = "without message-tags";
    await bare.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    const box = bare.getByPlaceholder(/Message #ameth/);
    await box.waitFor({ timeout: 8000 });
    await box.fill("/caps");
    await box.press("Enter");
    await bare.getByText(/message-tags is NOT enabled/).waitFor({ timeout: 4000 });
    const row = bare.locator('[data-mid="story1"]');
    await row.hover();
    await bare.getByRole("button", { name: "React with 👍" }).click();
    await bare.getByText(/did not enable message-tags, so your reaction was not sent to anyone/).waitFor({ timeout: 4000 });
    await row.hover();
    await bare.getByRole("button", { name: "React with 🎉" }).click().catch(() => {});
    await bare.waitForTimeout(300);
    if ((await bare.getByText(/did not enable message-tags, so your reaction was not sent to anyone/).count()) !== 1) errors.push("the warning was repeated for every reaction");
  } catch (e) {
    errors.push(`caps (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} caps command${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await bare.close();
}

// The "more reactions" panel on the newest message, in a short window.
{
  const page = await browser.newPage({ viewport: { width: 1100, height: 640 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  tagLines.length = 0;
  await installFixture(page);
  await page.goto(base);
  let step = "";
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    const rows = page.locator("[data-mid]");
    await rows.last().waitFor({ timeout: 8000 });
    // The lowest message on screen that can be reacted to.
    let row = null, mid = "";
    for (let i = (await rows.count()) - 1; i >= 0 && !row; i--) {
      const r = rows.nth(i);
      await r.scrollIntoViewIfNeeded();
      await r.hover();
      await page.waitForTimeout(150);
      if (await page.getByRole("button", { name: "More reactions" }).count()) { row = r; mid = await r.getAttribute("data-mid"); }
    }
    if (!row) throw new Error("no message offers reactions");

    step = "open";
    await page.getByRole("button", { name: "More reactions" }).click();
    const dlg = page.getByRole("dialog", { name: "Emoji" });
    await dlg.waitFor({ timeout: 4000 });
    const fits = await dlg.evaluate(el => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + 30);
      const bottom = document.elementFromPoint(r.x + r.width / 2, r.bottom - 30);
      return { onScreen: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth, topHit: el.contains(top), bottomHit: el.contains(bottom) };
    });
    if (!fits.onScreen || !fits.topHit || !fits.bottomHit) errors.push("the panel is cut off or covered: " + JSON.stringify(fits));

    step = "pick";
    const pick = dlg.getByRole("button").nth(20);
    const emoji = (await pick.innerText()).trim();
    await pick.click({ timeout: 3000 });
    await dlg.waitFor({ state: "detached", timeout: 3000 });
    const sent = tagLines.at(-1) || "";
    if (!new RegExp(`^@\\+draft/react=\\S+;\\+draft/reply=${mid} TAGMSG #ameth$`).test(sent)) errors.push("sent: " + sent);
    await page.getByRole("group", { name: "Reactions" }).getByRole("button", { name: new RegExp(emoji) }).first().waitFor({ timeout: 3000 });
  } catch (e) {
    errors.push(`more reactions (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} more reactions${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Replies: a reply shows its quoted parent, sending one carries the tag, the thread opens.
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  tagLines.length = 0;
  await installFixture(page);
  await page.goto(base);
  let step = "";
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });

    step = "quote";
    const quote = page.getByTestId("reply-quote").first();
    await quote.waitFor({ timeout: 8000 });
    const q = await quote.innerText();
    if (!/kavey/.test(q) || !/worth a read/.test(q)) errors.push("quote text: " + q);

    step = "thread link";
    const link = page.getByTestId("thread-link").first();
    await link.waitFor({ timeout: 5000 });
    if (!/1 reply/.test(await link.innerText())) errors.push("thread link: " + (await link.innerText()));
    await link.click();
    const panel = page.getByRole("complementary", { name: "Thread" });
    await panel.getByText("agreed, good read").waitFor({ timeout: 5000 });
    await panel.getByRole("button", { name: "Close thread" }).click();

    step = "send a reply";
    await page.locator('[data-mid="story1"]').hover();
    await page.getByRole("button", { name: "Reply", exact: true }).click();
    await page.getByText(/Replying to/).waitFor({ timeout: 3000 });
    const input = page.getByPlaceholder(/Message #ameth/);
    await input.fill("thanks for the link");
    await input.press("Enter");
    for (let i = 0; i < 60 && !tagLines.some(l => /PRIVMSG/.test(l)); i++) await page.waitForTimeout(50);
    const sent = tagLines.find(l => /PRIVMSG/.test(l)) || "";
    if (sent !== "@+draft/reply=story1 PRIVMSG #ameth :thanks for the link") errors.push("sent: " + sent);
    if (await page.getByText(/Replying to/).count()) errors.push("the reply banner stayed after sending");

    step = "cancel";
    await page.locator('[data-mid="story1"]').hover();
    await page.getByRole("button", { name: "Reply", exact: true }).click();
    await page.getByText(/Replying to/).waitFor({ timeout: 3000 });
    await page.getByRole("button", { name: "Cancel reply" }).click();
    if (await page.getByText(/Replying to/).count()) errors.push("cancel did not clear the reply");
    await input.fill("plain again");
    await input.press("Enter");
    await page.waitForTimeout(300);
    const plain = tagLines.filter(l => /plain again/.test(l));
    if (plain.length) errors.push("a cancelled reply was still tagged: " + plain[0]);
  } catch (e) {
    errors.push(`replies (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} replies${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Editing and deleting one's own messages, where the server allows it.
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  tagLines.length = 0;
  await installFixture(page);
  await page.goto(base);
  let step = "";
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });

    step = "not offered on others";
    await page.locator('[data-mid="story1"]').hover();
    await page.getByRole("toolbar", { name: "Message actions" }).waitFor({ timeout: 5000 });
    if (await page.getByRole("button", { name: "Edit" }).count() || await page.getByRole("button", { name: "Delete" }).count()) errors.push("edit or delete offered on someone else's message");

    step = "edit";
    await page.locator('[data-mid="own1"]').hover();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const box = page.getByLabel("Edit message");
    await box.fill("a typo here");
    await box.press("Enter");
    await page.getByText("a typo here").waitFor({ timeout: 5000 });
    await page.locator('[data-mid="own1"]').getByText("(edited)").waitFor({ timeout: 5000 });
    if (await page.getByText("a typo hear").count()) errors.push("the old text is still shown");
    if (!tagLines.some(l => l === "@+draft/edit=own1 PRIVMSG #ameth :a typo here")) errors.push("edit line: " + JSON.stringify(tagLines));

    step = "escape keeps the text";
    await page.locator('[data-mid="own1"]').hover();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByLabel("Edit message").fill("nope");
    await page.getByLabel("Edit message").press("Escape");
    if (await page.getByText("nope").count()) errors.push("Escape saved the edit");

    step = "delete";
    await page.locator('[data-mid="own2"]').hover();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await page.getByText("Delete this message for everyone?").waitFor({ timeout: 3000 });
    await page.getByRole("button", { name: "Delete", exact: true }).last().click();
    await page.locator('[data-mid="own2"]').getByText("This message was deleted.").waitFor({ timeout: 5000 });
    if (await page.getByText("please remove me").count()) errors.push("the deleted text is still shown");
    if (!tagLines.includes("REDACT #ameth own2")) errors.push("redact line: " + JSON.stringify(tagLines));
  } catch (e) {
    errors.push(`edit/delete (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} edit and delete${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Typing indicators: others' show in the footer, ours are sent (and can be switched off).
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  tagLines.length = 0;
  await installFixture(page);
  await page.goto(base);
  let step = "";
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    step = "received";
    await page.getByTestId("typing").getByText("bob is typing…").waitFor({ timeout: 8000 });

    step = "sent";
    const input = page.getByPlaceholder(/Message #ameth/);
    await input.focus();
    await page.keyboard.type("hello th");
    for (let i = 0; i < 40 && !tagLines.some(l => l === "@+typing=active TAGMSG #ameth"); i++) await page.waitForTimeout(50);
    if (!tagLines.some(l => l === "@+typing=active TAGMSG #ameth")) errors.push("no typing sent: " + JSON.stringify(tagLines));
    const activeCount = tagLines.filter(l => /\+typing=active/.test(l)).length;
    if (activeCount !== 1) errors.push(`expected one active in a burst, saw ${activeCount}`);
    await input.press("Enter");
    for (let i = 0; i < 40 && !tagLines.some(l => l === "@+typing=done TAGMSG #ameth"); i++) await page.waitForTimeout(50);
    if (!tagLines.some(l => l === "@+typing=done TAGMSG #ameth")) errors.push("done not sent on sending");

    step = "commands are not announced";
    tagLines.length = 0;
    await page.keyboard.type("/me waves");
    await page.waitForTimeout(300);
    if (tagLines.some(l => /typing/.test(l))) errors.push("typing sent for a command: " + JSON.stringify(tagLines));
    await input.fill("");

    step = "switched off";
    await page.getByTitle("Settings, admin, sign out").click();
    await page.getByText("Settings", { exact: true }).click();
    await page.getByText("Appearance", { exact: true }).click();
    await page.getByText("Let others see when I am typing").locator("xpath=../..").getByRole("button").click();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    tagLines.length = 0;
    await input.focus();
    await page.keyboard.type("quiet now");
    await page.waitForTimeout(400);
    if (tagLines.some(l => /typing/.test(l))) errors.push("typing sent with the setting off");
  } catch (e) {
    errors.push(`typing (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} typing${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Saved items and reminders.
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  savedPosts.length = 0;
  await installFixture(page);
  await page.goto(base);
  let step = "";
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });

    step = "save";
    await page.locator('[data-mid="story1"]').hover();
    await page.getByRole("button", { name: "Save for later" }).click();
    await page.locator('[data-mid="story1"]').hover();
    await page.getByRole("button", { name: "Remove from saved" }).waitFor({ timeout: 5000 });
    if (savedPosts.length !== 1 || savedPosts[0].msgid !== "story1" || savedPosts[0].target !== "#ameth") errors.push("save body: " + JSON.stringify(savedPosts));

    step = "remind";
    await page.getByRole("button", { name: "Remind me" }).click();
    await page.getByRole("menuitem", { name: "In 1 hour" }).click();
    for (let i = 0; i < 40 && savedPosts.length < 2; i++) await page.waitForTimeout(50);
    const at = savedPosts[1] && new Date(savedPosts[1].remind_at) - Date.now();
    if (!(at > 3500000 && at < 3700000)) errors.push("reminder time off: " + at);

    step = "panel";
    await page.getByRole("button", { name: "Saved", exact: true }).click();
    const panel = page.getByRole("complementary", { name: "Saved items" });
    const item = panel.getByTestId("saved-item");
    await item.waitFor({ timeout: 5000 });
    const text = await item.innerText();
    if (!/worth a read/.test(text) || !/Reminder/.test(text)) errors.push("panel item: " + text);
    await item.getByRole("button", { name: "Cancel reminder" }).click();
    await item.getByText(/Reminder/).waitFor({ state: "detached", timeout: 5000 });

    step = "remove";
    await item.getByRole("button", { name: "Remove" }).click();
    await panel.getByText("Nothing saved yet").waitFor({ timeout: 5000 });
    await panel.getByRole("button", { name: "Close saved" }).click();

    step = "a due reminder arrives";
    const input = page.getByPlaceholder(/Message #ameth/);
    await input.fill("/query kc-reminder-test");
    await input.press("Enter");
    await page.waitForTimeout(500);
    await page.getByText("ameth", { exact: true }).first().click();
    await page.getByText("⏰ Reminder: kavey: worth a read").waitFor({ timeout: 5000 });
  } catch (e) {
    errors.push(`saved (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} saved and reminders${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Settings: one Logs tab holds search, export, clear and the logging settings; browsing lives in Search.
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  await installFixture(page);
  await page.goto(base);
  let step = "";
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    await page.getByTitle("Settings, admin, sign out").click();
    await page.getByText("Settings", { exact: true }).click();

    step = "opens on profile";
    await page.getByRole("button", { name: "Save Avatar" }).waitFor({ timeout: 4000 });

    step = "one logs tab";
    if (await page.getByRole("button", { name: "Log tools" }).count()) errors.push("the separate Log tools tab is still there");
    await page.getByRole("button", { name: "Logs", exact: true }).click();
    await page.getByText("Enable Logging").waitFor({ timeout: 4000 });
    await page.getByText("Log Retention").waitFor({ timeout: 4000 });
    await page.getByText("Find something in your logs").waitFor({ timeout: 4000 });
    const kept = page.getByTestId("kept-count");
    await kept.getByText(/messages? will be exported/).waitFor({ timeout: 4000 });
    for (const raw of ["Timestamp", "SEARCH TEXT"]) {
      if (await page.getByText(raw, { exact: true }).count()) errors.push(`raw "${raw}" is still on the Logs page`);
    }
    if (await page.locator("table").count()) errors.push("the old results table is back");

    step = "scope";
    logRequests.length = 0;
    await page.getByLabel("FROM").fill("2020-01-01");
    for (let i = 0; i < 40 && !logRequests.length; i++) await page.waitForTimeout(50);
    if (logRequests.at(-1)?.date_from !== "2020-01-01") errors.push("the count ignored the date: " + JSON.stringify(logRequests.at(-1)));

    step = "clear needs confirmation";
    await page.getByRole("button", { name: /Clear all logs/ }).click();
    await page.getByText("Delete all logs?").waitFor({ timeout: 2000 });
    await page.getByRole("button", { name: "Cancel" }).click();

    step = "open search";
    await page.getByRole("button", { name: /Open search/ }).click();
    await page.getByRole("dialog", { name: "Search" }).waitFor({ timeout: 4000 });
    if (await page.getByText("Find something in your logs").count()) errors.push("settings stayed open behind search");
  } catch (e) {
    errors.push(`logs tab (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} logs tab${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Directory sign-in: the admin card and test, directory people in the list and form,
// and the password tab for someone who signs in with the directory.
{
  const errors = [];
  let step = "";
  const open = async page => {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    await page.getByTitle("Settings, admin, sign out").click();
  };
  const admin = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  admin.on("pageerror", e => errors.push(String(e)));
  await installFixture(admin);
  await admin.goto(base);
  try {
    await open(admin);
    step = "admin card";
    await admin.getByText("Admin panel", { exact: true }).click();
    const card = admin.getByTestId("directory-card");
    await card.getByText("ldaps://ldap.example.org:636").waitFor({ timeout: 5000 });
    for (const t of ["TLS (ldaps)", "cn=reader,dc=example,dc=org", "(memberOf=cn=admins,dc=example,dc=org)", "everyone the search finds"]) {
      if (!(await card.getByText(t).count())) errors.push(`the card does not show ${t}`);
    }
    if (await card.innerText().then(t => /password/i.test(t))) errors.push("the card mentions a password");

    step = "test";
    await card.getByRole("button", { name: "Test connection" }).click();
    await admin.getByTestId("directory-result").getByText(/Connected: yes/).waitFor({ timeout: 4000 });
    await card.getByLabel("Person to look up").fill("carol");
    await card.getByRole("button", { name: "Test connection" }).click();
    await admin.getByTestId("directory-result").getByText(/Found uid=carol/).waitFor({ timeout: 4000 });
    await card.getByLabel("Person to look up").fill("nobody");
    await card.getByRole("button", { name: "Test connection" }).click();
    await admin.getByTestId("directory-result").getByText("That person was not found.").waitFor({ timeout: 4000 });

    step = "re-check";
    recheckCalls.length = 0;
    await card.getByText(/confirmed again every 1 h/).waitFor({ timeout: 3000 });
    await card.getByRole("button", { name: "Re-check everyone now" }).click();
    const held = admin.getByTestId("recheck-result");
    await held.getByText(/Held: 3 of 4 people look removed \(ann, ben, cat\)/).waitFor({ timeout: 4000 });
    if (recheckCalls.length !== 1 || recheckCalls[0].includes("force")) errors.push("the first re-check should not be forced");
    admin.once("dialog", d => d.dismiss());
    await held.getByRole("button", { name: "Switch them off anyway" }).click();
    await admin.waitForTimeout(300);
    if (recheckCalls.length !== 1) errors.push("declining the confirmation still forced a re-check");
    admin.once("dialog", d => d.accept());
    await held.getByRole("button", { name: "Switch them off anyway" }).click();
    await held.getByText(/switched off: ann, ben, cat/).waitFor({ timeout: 4000 });
    if (recheckCalls.length !== 2 || !recheckCalls[1].includes("force=1")) errors.push("accepting did not force the re-check");

    step = "edit settings";
    ldapSettingsCalls.length = 0;
    await card.getByRole("button", { name: "Edit settings" }).click();
    const form = admin.getByTestId("directory-form");
    await form.waitFor({ timeout: 4000 });
    if ((await form.getByLabel("Server address").inputValue()) !== "ldaps://ldap.example.org:636") errors.push("the form is not filled with the current settings");
    if (!(await form.getByLabel("Search filter").isDisabled())) errors.push("a setting fixed by the environment can be edited");
    if (!(await form.getByText(/set by the environment/).count())) errors.push("a locked setting is not labelled");
    const pwInput = form.getByLabel("Lookup password");
    if ((await pwInput.inputValue()) !== "") errors.push("the saved lookup password is shown");
    if (!(await pwInput.getAttribute("placeholder"))?.includes("saved")) errors.push("the form does not say a password is saved");

    // The directory's own certificate: shown, kept when untouched, replaced when pasted, a key refused.
    const certBox = form.getByLabel("Directory's certificate");
    if (!(await certBox.inputValue()).includes("BEGIN CERTIFICATE")) errors.push("the saved certificate is not in the box");
    await form.getByTestId("directory-cert-info").getByText(/Trusted: Example Directory CA · authority · valid until 2027-06-30/).waitFor({ timeout: 3000 });
    await certBox.fill("-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----");
    if (await form.getByTestId("directory-cert-info").count()) errors.push("the old certificate's details stay up while the text is being changed");
    await form.getByRole("button", { name: "Test these settings" }).click();
    await form.getByTestId("directory-form-message").getByText(/Never paste a private key/).waitFor({ timeout: 4000 });
    await certBox.fill("-----BEGIN CERTIFICATE-----\nMIIBnew\n-----END CERTIFICATE-----");
    ldapSettingsCalls.length = 0;
    await form.getByLabel("People are found in").fill("ou=staff,dc=example,dc=org");
    await form.getByLabel("Person to try").fill("carol");
    await form.getByRole("button", { name: "Test these settings" }).click();
    await form.getByTestId("directory-form-test").getByText(/Found uid=carol/).waitFor({ timeout: 4000 });
    const tried = ldapSettingsCalls.find(c => c.method === "TEST");
    if (!tried || tried.body.user_base !== "ou=staff,dc=example,dc=org" || tried.body.username !== "carol") errors.push("testing did not send the edited settings");
    if (ldapSettingsCalls.some(c => c.method === "PUT")) errors.push("testing saved the settings");

    await form.getByRole("button", { name: "Save", exact: true }).click();
    await admin.waitForFunction(() => !document.querySelector('[data-testid="directory-form"]'), null, { timeout: 4000 });
    const put = ldapSettingsCalls.find(c => c.method === "PUT");
    if (!put || put.body.user_base !== "ou=staff,dc=example,dc=org" || put.body.recheck_seconds !== 3600) errors.push("save sent the wrong settings: " + JSON.stringify(put));
    if (!put || !put.body.ca_cert.includes("MIIBnew")) errors.push("the pasted certificate was not sent: " + JSON.stringify(put && put.body.ca_cert));
    if (put && put.body.bind_password) errors.push("a password was sent although none was typed");

    await card.getByRole("button", { name: "Edit settings" }).click();
    const form2 = admin.getByTestId("directory-form");
    await form2.getByLabel("Lookup password").fill("new-secret");
    await form2.getByLabel("Confirm people again every (minutes, 0 = never)").fill("30");
    await form2.getByRole("button", { name: "Save", exact: true }).click();
    await admin.waitForFunction(() => !document.querySelector('[data-testid="directory-form"]'), null, { timeout: 4000 });
    const put2 = ldapSettingsCalls.filter(c => c.method === "PUT")[1];
    if (!put2 || put2.body.bind_password !== "new-secret" || put2.body.recheck_seconds !== 1800) errors.push("a typed password or interval was not sent: " + JSON.stringify(put2));

    step = "choose from the directory";
    ldapSettingsCalls.length = 0;
    await card.getByRole("button", { name: "Edit settings" }).click();
    const pick = admin.getByTestId("directory-form");
    await pick.waitFor({ timeout: 4000 });
    if (await pick.locator("select").count()) errors.push("lists are shown before the directory was read");
    await pick.getByLabel("People are found in").fill("ou=broken");
    await pick.getByRole("button", { name: "Choose from the directory" }).click();
    await pick.getByTestId("directory-form-message").getByText(/could not connect/).waitFor({ timeout: 4000 });
    if (await pick.locator("select").count()) errors.push("a failed read still turned the fields into lists");
    await pick.getByLabel("People are found in").fill("ou=staff,dc=example,dc=org");
    await pick.getByRole("button", { name: "Choose from the directory" }).click();
    await pick.getByText(/Found 2 groups under dc=example,dc=org and 5 fields/).waitFor({ timeout: 4000 });
    const browsed = ldapSettingsCalls.filter(c => c.method === "BROWSE").at(-1);
    if (!browsed || browsed.body.user_base !== "ou=staff,dc=example,dc=org") errors.push("reading the directory did not send the edited settings");
    if (ldapSettingsCalls.some(c => c.method === "PUT")) errors.push("reading the directory saved the settings");
    if (!(await pick.getByLabel("Search filter", { exact: true }).isDisabled())) errors.push("a locked search filter became editable");
    // a filter written by hand before is kept and shown as one
    if ((await pick.getByLabel("Who is an admin", { exact: true }).inputValue()) !== "__custom") errors.push("a hand-written admin filter is not shown as custom");
    if ((await pick.getByLabel("Who is an admin (written by hand)").inputValue()) !== "(memberOf=cn=admins,dc=example,dc=org)") errors.push("the hand-written admin filter was changed");
    // pick a group, and the right filter is made
    await pick.getByLabel("Who may sign in", { exact: true }).selectOption("g:irc");
    if (await pick.getByLabel("Who may sign in (written by hand)").count()) errors.push("a filter box shows for a picked group");
    if (!(await pick.getByLabel("Who may sign in", { exact: true }).locator("option", { hasText: "Members of irc (14)" }).count())) errors.push("groups are not listed with their size");
    await pick.getByLabel("Display name field", { exact: true }).selectOption("mail");
    await pick.getByRole("button", { name: "Save", exact: true }).click();
    await admin.waitForFunction(() => !document.querySelector('[data-testid="directory-form"]'), null, { timeout: 4000 });
    const picked = ldapSettingsCalls.find(c => c.method === "PUT");
    if (!picked || picked.body.allow_filter !== "(&(cn=irc)(|(member={dn})(uniqueMember={dn})(memberUid={username})))") errors.push("picking a group made: " + JSON.stringify(picked && picked.body.allow_filter));
    if (picked && picked.body.admin_filter !== "(memberOf=cn=admins,dc=example,dc=org)") errors.push("the admin filter changed: " + JSON.stringify(picked.body.admin_filter));
    if (picked && picked.body.group_base !== "dc=example,dc=org") errors.push("picking a group did not fill in where groups are searched: " + JSON.stringify(picked.body.group_base));
    if (picked && picked.body.display_attr !== "mail") errors.push("the display field was not sent: " + JSON.stringify(picked.body.display_attr));

    await card.getByRole("button", { name: "Edit settings" }).click();
    admin.once("dialog", d => d.accept());
    await admin.getByTestId("directory-form").getByRole("button", { name: "Remove saved settings" }).click();
    await admin.waitForFunction(() => !document.querySelector('[data-testid="directory-form"]'), null, { timeout: 4000 });
    if (!ldapSettingsCalls.some(c => c.method === "DELETE")) errors.push("removing the saved settings did not call the server");

    step = "move local accounts";
    moveCalls.length = 0;
    await card.getByRole("button", { name: "Move local accounts to the directory…" }).click();
    const mv = admin.getByTestId("directory-move-admin");
    await mv.getByText("ann", { exact: true }).waitFor({ timeout: 4000 });
    const boxFor = n => mv.getByRole("checkbox", { name: `Move ${n}` });
    for (const [n, want] of [["ann", true], ["dee", true], ["koree", false], ["ben", false], ["cy", false], ["eve", false]]) {
      const usable = await boxFor(n).isEnabled();
      if (want && (!usable || !(await boxFor(n).isChecked()))) errors.push(`${n} should be offered and ticked`);
      if (!want && (usable || (await boxFor(n).isChecked()))) errors.push(`${n} should not be movable`);
    }
    await mv.getByText(/this is you: move your own account in Settings/).waitFor({ timeout: 2000 });
    await mv.getByText(/role admin becomes user/).waitFor({ timeout: 2000 });
    await mv.getByText(/the directory does not allow them in/).waitFor({ timeout: 2000 });
    const go = mv.getByRole("button", { name: /^Move \d+ account/ });
    if (!(await go.isDisabled())) errors.push("moving was possible before confirming");
    if (!/Move 2 accounts/.test(await go.innerText())) errors.push("the button does not count the chosen accounts: " + await go.innerText());
    await boxFor("dee").uncheck();
    if (!/Move 1 account$/.test(await go.innerText())) errors.push("unticking did not change the count");
    await boxFor("dee").check();
    await mv.getByRole("checkbox", { name: "Same people" }).check();
    await go.click();
    await mv.getByTestId("move-result").getByText("Moved: ann, dee").waitFor({ timeout: 4000 });
    await mv.getByTestId("move-result").getByText("Skipped ben: not found in the directory").waitFor({ timeout: 2000 });
    const sent = moveCalls.find(c => c.what === "admin");
    if (!sent || JSON.stringify(sent.body) !== JSON.stringify({ user_ids: ["m1", "m4"], confirm: true })) errors.push("the move sent: " + JSON.stringify(sent));

    step = "list and form";
    await admin.getByText("switched off", { exact: true }).waitFor({ timeout: 3000 });
    await admin.getByText(/confirmed by the directory 20 min ago/).waitFor({ timeout: 3000 });
    await admin.getByText("directory", { exact: true }).first().waitFor({ timeout: 3000 });
    await admin.getByText("@carol").locator("xpath=ancestor::div[contains(@style,'padding: 14px')][1]").getByRole("button", { name: "Edit" }).click();
    await admin.getByText("there is no password to set here").waitFor({ timeout: 3000 });
    if (await admin.getByText("New Password").count()) errors.push("a password field is offered for a directory person");
  } catch (e) {
    errors.push(`directory admin (${step}): ` + e.message.split("\n")[0]);
  }
  await admin.close();

  const person = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  person.on("pageerror", e => errors.push(String(e)));
  await installFixture(person);
  await person.route("**/api/v1/auth/me", route => route.fulfill({ status: 200, contentType: "application/json",
    body: JSON.stringify({ id: "u2", username: "carol", display_name: "Carol Jones", role: "user", theme: "dark", auth_source: "ldap" }) }));
  await person.goto(base);
  try {
    step = "directory person";
    await open(person);
    await person.getByText("Settings", { exact: true }).click();
    await person.getByRole("button", { name: "Password", exact: true }).click();
    await person.getByTestId("directory-password").waitFor({ timeout: 4000 });
    if (await person.getByText("Current Password").count()) errors.push("a password form is shown to a directory person");
    await person.getByRole("button", { name: "Account", exact: true }).click();
    await person.getByRole("button", { name: /Delete/ }).first().click().catch(() => {});
    await person.getByText("Confirm your directory password").waitFor({ timeout: 3000 });
  } catch (e) {
    errors.push(`directory person (${step}): ` + e.message.split("\n")[0]);
  }
  await person.close();
  console.log(`${errors.length ? "FAIL" : "ok  "} directory sign-in screens${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
}

// The Sepia theme: listed, previewed in its own colours, applied and remembered.
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  await installFixture(page);
  await page.goto(base);
  let step = "";
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    await page.getByTitle("Settings, admin, sign out").click();
    await page.getByText("Settings", { exact: true }).click();
    await page.getByRole("button", { name: "Themes", exact: true }).click();

    step = "listed";
    const card = page.getByText("Sepia", { exact: true }).first();
    await card.waitFor({ timeout: 4000 });
    const cardBg = await card.evaluate(el => {
      let n = el;
      while (n && n.parentElement) {
        const grid = n.parentElement;
        if (getComputedStyle(grid).display === "grid") {
          const preview = n.querySelector("div");
          return preview ? getComputedStyle(preview).backgroundColor : "";
        }
        n = n.parentElement;
      }
      return "";
    });
    if (cardBg !== "rgb(244, 236, 216)") errors.push("the Sepia preview is not drawn in Sepia colours: " + cardBg);

    step = "chosen";
    const patch = page.waitForRequest(r => r.url().endsWith("/api/v1/profile") && r.method() === "PATCH" && (r.postData() || "").includes("\"theme\""), { timeout: 4000 });
    await card.click();
    const sent = JSON.parse((await patch).postData() || "{}");
    if (sent.theme !== "sepia") errors.push("the choice was not saved to the profile: " + JSON.stringify(sent));
    await page.waitForFunction(() => document.body.style.backgroundColor === "rgb(244, 236, 216)", null, { timeout: 4000 });
    if ((await page.evaluate(() => localStorage.getItem("kc_theme"))) !== "sepia") errors.push("the choice is not remembered in the browser");

    step = "stays after reload";
    await page.reload();
    await page.waitForFunction(() => document.body.style.backgroundColor === "rgb(244, 236, 216)", null, { timeout: 8000 });
  } catch (e) {
    errors.push(`sepia (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} sepia theme${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Backup and restore: a person's own, and the whole server's.
{
  const errors = [];
  let step = "";
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on("pageerror", e => errors.push(String(e)));
  await installFixture(page);
  await page.goto(base);
  const file = { name: "backup.gz", mimeType: "application/gzip", buffer: Buffer.from("not really a backup") };
  try {
    step = "my data";
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    await page.getByTitle("Settings, admin, sign out").click();
    await page.getByText("Settings", { exact: true }).click();
    await page.getByRole("button", { name: "Data", exact: true }).click();
    const mine = page.getByTestId("backup-user");
    await mine.waitFor({ timeout: 4000 });

    step = "download";
    backupCalls.length = 0;
    await mine.getByLabel("Passphrase (optional)").fill("short");
    if (!(await mine.getByRole("button", { name: /Download backup/ }).isDisabled())) errors.push("a short passphrase can be used");
    await mine.getByLabel("Passphrase (optional)").fill("");
    const dl = page.waitForEvent("download", { timeout: 4000 });
    await mine.getByRole("button", { name: /Download backup/ }).click();
    const d = await dl;
    if (d.suggestedFilename() !== "korechat-test-2026-12-05.korechat-backup.gz") errors.push("the download has the wrong name: " + d.suggestedFilename());
    const ex = backupCalls.find(c => c.kind === "export");
    if (!ex || ex.admin || ex.body.history !== true || ex.body.passphrase !== "") errors.push("the export request was wrong: " + JSON.stringify(ex));

    step = "preview first";
    await mine.getByTestId("backup-file-user").setInputFiles(file);
    if (!(await mine.getByRole("button", { name: "Restore", exact: true }).isDisabled())) errors.push("Restore can be pressed before a preview");
    await mine.getByLabel("Passphrase (if the file has one)").fill("wrong-wrong-wrong");
    await mine.getByRole("button", { name: "Preview" }).click();
    await mine.getByRole("alert").getByText(/passphrase is wrong/).waitFor({ timeout: 4000 });
    if (!(await mine.getByRole("button", { name: "Restore", exact: true }).isDisabled())) errors.push("Restore is enabled after a failed preview");

    await mine.getByLabel("Passphrase (if the file has one)").fill("right-right-right");
    await mine.getByRole("button", { name: "Preview" }).click();
    const pv = mine.getByTestId("backup-preview");
    await pv.getByText(/Nothing has been changed yet/).waitFor({ timeout: 4000 });
    for (const t of [/1,200 messages added/, /1 network added/, /1 network already there/, /left out/]) {
      if (!(await pv.getByText(t).count())) errors.push("the preview does not say " + t);
    }
    const pc = backupCalls.filter(c => c.kind === "restore").pop();
    if (!pc.dry || !pc.fileLast || pc.passphrase !== "right-right-right") errors.push("the preview request was wrong: " + JSON.stringify(pc));

    step = "changing an option clears the preview";
    await mine.getByLabel(/Replace my settings/).check();
    if (await mine.getByTestId("backup-preview").count()) errors.push("an old preview is still shown after an option changed");
    if (!(await mine.getByRole("button", { name: "Restore", exact: true }).isDisabled())) errors.push("Restore stayed enabled after an option changed");

    step = "restore";
    await mine.getByRole("button", { name: "Preview" }).click();
    await mine.getByTestId("backup-preview").waitFor({ timeout: 4000 });
    await mine.getByRole("button", { name: "Restore", exact: true }).click();
    await mine.getByTestId("backup-done").getByText(/your settings were replaced/).waitFor({ timeout: 4000 });
    const rc = backupCalls.filter(c => c.kind === "restore").pop();
    if (rc.dry || rc.apply !== "true") errors.push("the real restore request was wrong: " + JSON.stringify(rc));
    if (await mine.getByTestId("backup-preview").count()) errors.push("the preview stays after restoring");
    await page.keyboard.press("Escape");
  } catch (e) {
    errors.push(`backup, own data (${step}): ` + e.message.split("\n")[0]);
  }
  try {
    step = "admin";
    await page.reload();
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    await page.getByTitle("Settings, admin, sign out").click();
    await page.getByText("Admin panel", { exact: true }).click();
    const inst = page.getByTestId("backup-instance");
    await inst.waitFor({ timeout: 5000 });
    backupCalls.length = 0;
    if (!(await inst.getByRole("button", { name: /Download backup/ }).isDisabled())) errors.push("a server backup can be made without a passphrase");
    await inst.getByLabel("Passphrase (required)").fill("a long passphrase");
    const dl = page.waitForEvent("download", { timeout: 4000 });
    await inst.getByRole("button", { name: /Download backup/ }).click();
    await dl;
    const ex = backupCalls.find(c => c.kind === "export");
    if (!ex || !ex.admin || ex.body.passphrase !== "a long passphrase") errors.push("the server export request was wrong: " + JSON.stringify(ex));

    await inst.getByTestId("backup-file-instance").setInputFiles(file);
    await inst.locator("select").selectOption("merge");
    await inst.getByRole("button", { name: "Preview" }).click();
    const pv = inst.getByTestId("backup-preview");
    await pv.getByText(/2 accounts added/).waitFor({ timeout: 4000 });
    if (!(await pv.getByText(/1 account left alone because they already exist/).count())) errors.push("skipped accounts are not reported");
    const pc = backupCalls.filter(c => c.kind === "restore").pop();
    if (!pc.admin || !pc.dry || pc.existing !== "merge") errors.push("the server restore request was wrong: " + JSON.stringify(pc));
  } catch (e) {
    errors.push(`backup, server (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} backup and restore${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Push notifications: turning them on for this device, sending a test, keeping
// the server's copy of the settings current, and turning them off. Headless
// Chromium has no push service, so the browser's push API is replaced by a
// fake; the server calls and the page's behaviour are the real ones.
{
  const errors = [];
  let step = "";
  const stub = () => {
    let sub = null;
    let perm = "default";
    Object.defineProperty(Notification, "permission", { get: () => perm, configurable: true });
    Notification.requestPermission = async () => { perm = "granted"; return perm; };
    const mk = () => ({
      endpoint: "https://push.example.test/send/abc",
      toJSON() { return { endpoint: this.endpoint, keys: { p256dh: "BDEVICEKEY", auth: "AUTHSECRET" } }; },
      unsubscribe: async () => { sub = null; return true; },
    });
    const reg = { pushManager: { getSubscription: async () => sub, subscribe: async o => { window.__subscribedWith = Array.from(o.applicationServerKey).length; sub = mk(); return sub; } } };
    navigator.serviceWorker.getRegistration = async () => reg;
    navigator.serviceWorker.register = async () => reg;
    Object.defineProperty(navigator.serviceWorker, "ready", { get: () => Promise.resolve(reg), configurable: true });
  };
  const open = async page => {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    await page.getByTitle("Settings, admin, sign out").click();
    await page.getByText("Settings", { exact: true }).click();
    await page.getByRole("button", { name: "Notifications", exact: true }).click();
    return page.getByTestId("push-settings");
  };
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on("pageerror", e => errors.push(String(e)));
  await page.addInitScript(stub);
  await installFixture(page);
  await page.goto(base);
  try {
    step = "off to start with";
    const box = await open(page);
    await box.getByText("Status: off for this device").waitFor({ timeout: 5000 });
    await box.getByText("Show the message text in the notification").waitFor({ timeout: 3000 });
    if (await box.getByLabel("Show the message text in the notification").isChecked()) errors.push("message text is on by default");

    step = "turn on";
    pushCalls.length = 0;
    await box.getByRole("button", { name: "Turn on" }).click();
    await box.getByText("Push notifications are on for this device.").waitFor({ timeout: 5000 });
    await box.getByText("Status: on for this device").waitFor({ timeout: 3000 });
    const put = pushCalls.find(c => c.method === "PUT");
    if (!put) errors.push("turning on did not register the device");
    else {
      if (put.body.endpoint !== "https://push.example.test/send/abc" || put.body.keys.p256dh !== "BDEVICEKEY") errors.push("the device was registered wrongly: " + JSON.stringify(put.body));
      if (put.body.include_text !== false) errors.push("the text was included without being asked");
      if (put.body.prefs.mentions !== true || put.body.prefs.dms !== true || typeof put.body.prefs.tz !== "string") errors.push("the settings sent were wrong: " + JSON.stringify(put.body.prefs));
      if (!/ on /.test(put.body.label) && put.body.label !== "Browser") errors.push("label: " + put.body.label);
    }
    if ((await page.evaluate(() => window.__subscribedWith)) !== 65) errors.push("subscribed with a key that is not 65 bytes");

    step = "test";
    await box.getByRole("button", { name: "Send a test" }).click();
    await box.getByText(/Sent\. A notification should appear/).waitFor({ timeout: 5000 });
    if (!pushCalls.some(c => c.method === "TEST" && c.body.endpoint === "https://push.example.test/send/abc")) errors.push("the test was not asked for");

    step = "settings follow";
    pushCalls.length = 0;
    await box.getByLabel("Show the message text in the notification").check();
    await page.waitForFunction(() => localStorage.getItem("kc_push_text") === "1", null, { timeout: 3000 });
    await page.waitForTimeout(400);
    const upd = pushCalls.filter(c => c.method === "PUT").pop();
    if (!upd || upd.body.include_text !== true) errors.push("choosing to show the text was not sent to the server: " + JSON.stringify(upd));
    pushCalls.length = 0;
    await page.getByRole("button", { name: "1 hour" }).click();
    await page.waitForFunction(() => true);
    await page.waitForTimeout(1600);
    const dnd = pushCalls.filter(c => c.method === "PUT").pop();
    if (!dnd || !(dnd.body.prefs.dndUntil > Date.now())) errors.push("pausing notifications was not sent to the server: " + JSON.stringify(dnd?.body?.prefs));

    step = "turn off";
    pushCalls.length = 0;
    await box.getByRole("button", { name: "Turn off" }).click();
    await box.getByText("Push notifications are off for this device.").waitFor({ timeout: 5000 });
    if (!pushCalls.some(c => c.method === "DELETE" && c.body.endpoint === "https://push.example.test/send/abc")) errors.push("turning off did not remove the device on the server");
    await box.getByText("Status: off for this device").waitFor({ timeout: 3000 });
    await page.waitForTimeout(1500);
    if (pushCalls.some(c => c.method === "PUT")) errors.push("settings were sent for a device that is off");
  } catch (e) {
    errors.push(`push settings (${step}): ` + e.message.split("\n")[0]);
  }
  await page.close();

  // A device the push service has forgotten says so, and goes back to off.
  const gone = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  gone.on("pageerror", e => errors.push(String(e)));
  await gone.addInitScript(stub);
  await installFixture(gone, { pushTestGone: true });
  await gone.goto(base);
  try {
    step = "a forgotten device";
    const box = await open(gone);
    await box.getByRole("button", { name: "Turn on" }).click();
    await box.getByRole("button", { name: "Send a test" }).click();
    await box.getByText(/no longer knows this device/).waitFor({ timeout: 5000 });
    await box.getByText("Status: off for this device").waitFor({ timeout: 5000 });
  } catch (e) {
    errors.push(`push settings (${step}): ` + e.message.split("\n")[0]);
  }
  await gone.close();

  // The server has no push set up: the section says so and offers nothing.
  const off = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  off.on("pageerror", e => errors.push(String(e)));
  await off.addInitScript(stub);
  await installFixture(off, { pushOff: true });
  await off.goto(base);
  try {
    step = "server without push";
    const box = await open(off);
    await box.getByText("Push notifications are not set up on this server.").waitFor({ timeout: 5000 });
    if (await box.getByRole("button", { name: "Turn on" }).count()) errors.push("a button to turn on is offered when the server has no push");
  } catch (e) {
    errors.push(`push settings (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} push settings${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await off.close();
}

// A real phone: touch screen, narrow window. No sideways scroll, fingertip-sized
// buttons, swipe to open and close the menu, tap a message for its actions, the
// message box staying above a shrunken (keyboard) screen, and installing.
{
  const errors = [];
  let step = "";
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on("pageerror", e => errors.push(String(e)));
  await installFixture(page);
  await page.goto(base);
  const cdp = await ctx.newCDPSession(page);
  const swipe = async (x0, y0, x1, y1) => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x0, y: y0 }] });
    for (let i = 1; i <= 6; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x0 + ((x1 - x0) * i) / 6, y: y0 + ((y1 - y0) * i) / 6 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const overflow = () => page.evaluate(() => ({ doc: document.documentElement.scrollWidth - innerWidth, body: document.body.scrollWidth - innerWidth }));
  try {
    step = "swipe opens the menu";
    await page.getByText("☰").first().waitFor({ timeout: 8000 }); // the app has loaded
    // The page is busy for a moment after it loads and touches queue behind that:
    // wait until it draws smoothly.
    await page.evaluate(() => new Promise(done => {
      let last = performance.now(), calm = 0;
      const tick = now => { calm = now - last < 40 ? calm + 1 : 0; last = now; calm >= 12 ? done() : requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    }));
    await swipe(40, 400, 230, 410);
    await page.getByText("Add network").waitFor({ timeout: 3000 });

    step = "swipe closes the menu";
    await swipe(260, 500, 60, 505);
    await page.getByText("Add network").waitFor({ state: "hidden", timeout: 3000 });

    step = "a swipe from the middle of the screen leaves the menu shut";
    await swipe(200, 400, 360, 405);
    await page.waitForTimeout(300);
    if (await page.getByText("Add network").count()) errors.push("the menu opened from a swipe that did not start at the edge");

    step = "a downward drag does not open it";
    await swipe(40, 300, 90, 600);
    await page.waitForTimeout(300);
    if (await page.getByText("Add network").count()) errors.push("scrolling opened the menu");

    step = "the channel is showing";
    // Depending on timing the phone starts on the network's own window: pick the channel.
    if (!(await page.locator('[data-mid="story1"]').waitFor({ timeout: 4000 }).then(() => true, () => false))) {
      await page.getByText("☰").first().tap();
      await page.getByText("Add network").waitFor({ timeout: 3000 });
      await page.getByText("ameth", { exact: true }).first().tap();
      await page.getByText("Add network").waitFor({ state: "hidden", timeout: 3000 });
    }
    await page.locator('[data-mid="story1"]').waitFor({ timeout: 15000 });

    step = "no sideways scroll";
    let o = await overflow();
    if (o.doc > 0 || o.body > 0) errors.push(`the page scrolls sideways by ${Math.max(o.doc, o.body)}px at 390 wide`);
    for (const w of [360, 320]) {
      await page.setViewportSize({ width: w, height: 700 });
      await page.waitForTimeout(250);
      o = await overflow();
      if (o.doc > 0 || o.body > 0) errors.push(`the page scrolls sideways by ${Math.max(o.doc, o.body)}px at ${w} wide`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);

    step = "buttons are big enough";
    const small = await page.evaluate(() => [...document.querySelectorAll(".kc-header button, .kc-inputbar button")]
      .map(b => ({ b, r: b.getBoundingClientRect() })).filter(x => x.r.width > 0 && (x.r.height < 40 || x.r.width < 40))
      .map(x => (x.b.getAttribute("aria-label") || x.b.title || x.b.textContent || "?").trim().slice(0, 20) + " " + Math.round(x.r.width) + "x" + Math.round(x.r.height)));
    if (small.length) errors.push("buttons under 40px: " + small.join(", "));

    step = "tap a message";
    await page.locator('[data-mid="story2"]').tap({ position: { x: 150, y: 6 } });
    const bar = page.getByRole("toolbar", { name: "Message actions" });
    await bar.waitFor({ timeout: 3000 });
    const tiny = await bar.getByRole("button").evaluateAll(bs => bs.map(b => b.getBoundingClientRect()).filter(r => r.width < 40 || r.height < 40).length);
    if (tiny) errors.push(`${tiny} message action buttons are under 40px`);
    const edge = await bar.evaluate(el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right }; });
    if (edge.left < 0 || edge.right > 390) errors.push(`the action bar is cut off: ${Math.round(edge.left)} to ${Math.round(edge.right)}`);
    // The bar can sit over its own message, so a tap elsewhere puts it away.
    await page.locator(".kc-header").tap({ position: { x: 100, y: 30 } });
    await bar.waitFor({ state: "hidden", timeout: 3000 });
    await page.locator('[data-mid="story2"]').tap({ position: { x: 150, y: 6 } });
    await bar.waitFor({ timeout: 3000 });
    await page.locator('[data-mid="own1"]').tap({ position: { x: 150, y: 4 } });
    await page.waitForTimeout(300);
    if ((await page.getByRole("toolbar", { name: "Message actions" }).count()) !== 1) errors.push("action bars piled up on several messages");
    await page.locator(".kc-header").tap({ position: { x: 100, y: 30 } });
    await bar.waitFor({ state: "hidden", timeout: 3000 });

    step = "tapping a link does not open the actions";
    await page.locator('[data-mid="story1"] a').first().tap();
    await page.getByText("Open external link?").waitFor({ timeout: 3000 }); // the link was what got tapped
    if (await bar.count()) errors.push("tapping a link showed the message actions");
    await page.getByRole("button", { name: "Cancel" }).tap();
    await page.getByText("Open external link?").waitFor({ state: "hidden", timeout: 3000 });

    step = "the message box fills the screen and stays above a shorter one";
    {
      const probe = () => page.evaluate(() => { const r = document.querySelector(".kc-inputbar").getBoundingClientRect(); return { bottom: Math.round(r.bottom), h: innerHeight, kb: getComputedStyle(document.documentElement).getPropertyValue("--kc-kb") }; });
      let box = await probe();
      if (Math.abs(box.bottom - box.h) > 1) errors.push(`the message box is not at the bottom of the screen (${box.bottom} of ${box.h})`);
      await page.setViewportSize({ width: 390, height: 420 });
      await page.waitForTimeout(400);
      box = await probe();
      if (Math.abs(box.bottom - box.h) > 1) errors.push(`the message box is not at the bottom of a shorter screen (${box.bottom} of ${box.h})`);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(300);
      // an on-screen keyboard: the visible area shrinks, the window does not
      await page.evaluate(() => {
        const vv = window.visualViewport;
        Object.defineProperty(vv, "height", { configurable: true, get: () => 500 });
        vv.dispatchEvent(new Event("resize"));
      });
      await page.waitForTimeout(300);
      box = await probe();
      if (box.kb.trim() !== "344px") errors.push("the keyboard inset was not tracked: " + JSON.stringify(box.kb));
      if (box.bottom > 500 + 1) errors.push(`the message box is under the keyboard (${box.bottom} > 500)`);
      const pad = () => page.evaluate(() => getComputedStyle(document.querySelector(".kc-inputbar")).paddingBottom);
      if ((await pad()) !== "12px") errors.push("the box kept home bar space while the keyboard was up: " + await pad());
      await page.evaluate(() => { document.documentElement.style.removeProperty("--kc-safe-b"); document.documentElement.style.setProperty("--kc-safe-b", "34px"); });
      if ((await pad()) !== "46px") errors.push("the message box does not extend through the home bar space: " + await pad());
      await page.evaluate(() => { delete window.visualViewport.height; window.visualViewport.dispatchEvent(new Event("resize")); });
      await page.waitForTimeout(300);
      box = await probe();
      if (box.kb.trim() !== "0px" || Math.abs(box.bottom - box.h) > 1) errors.push("the box did not come back down after the keyboard closed: " + JSON.stringify(box));
    }

    step = "the timeline does not scroll sideways";
    {
      await page.getByText("ameth", { exact: true }).first().tap().catch(() => {});
      await page.getByTestId("timeline").waitFor({ timeout: 5000 });
      await page.getByText("wwwwwwwwwwwwwwwwwwww", { exact: false }).first().waitFor({ timeout: 5000 });
      const wide = () => page.evaluate(() => {
        const tl = document.querySelector('[data-testid="timeline"]');
        tl.scrollLeft = 80; // what a sideways swipe does
        const r = {
          timeline: tl.scrollWidth - tl.clientWidth, moved: tl.scrollLeft,
          page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          root: document.getElementById("root").scrollWidth - document.getElementById("root").clientWidth,
          rootMoved: document.getElementById("root").scrollLeft,
          touch: getComputedStyle(tl).touchAction, overflowX: getComputedStyle(tl).overflowX, bounce: getComputedStyle(tl).overscrollBehaviorX,
          sticks: [...tl.querySelectorAll("*")].filter(el => el.getBoundingClientRect().right > window.innerWidth + 1).length,
        };
        tl.scrollLeft = 0;
        return r;
      });
      // a picture wider than the screen shrinks to fit the column, so none of it is cut off
      await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="timeline"] img')].some(i => i.naturalWidth === 900), null, { timeout: 8000 });
      const pic = await page.evaluate(() => {
        const i = [...document.querySelectorAll('[data-testid="timeline"] img')].find(x => x.naturalWidth === 900);
        const tl = document.querySelector('[data-testid="timeline"]').getBoundingClientRect(), b = i.getBoundingClientRect();
        return { right: Math.round(b.right), edge: Math.round(tl.right), width: Math.round(b.width), height: Math.round(b.height) };
      });
      if (pic.right > pic.edge) errors.push("a wide picture is cut off at the screen edge: " + JSON.stringify(pic));
      if (Math.abs(pic.width / pic.height - 900 / 240) > 0.1) errors.push("a wide picture was squashed: " + JSON.stringify(pic));
      const w = await wide();
      if (w.moved !== 0 || w.timeline > 0) errors.push("the timeline can be scrolled sideways: " + JSON.stringify(w));
      if (w.page > 0 || w.root > 0 || w.rootMoved !== 0) errors.push("the page can be scrolled sideways: " + JSON.stringify(w));
      if (w.sticks > 0) errors.push(w.sticks + " things in the timeline reach past the edge of the screen");
      if (w.overflowX !== "hidden" || !/pan-y/.test(w.touch) || w.bounce !== "none") errors.push("nothing keeps a sideways drag off the timeline: " + JSON.stringify(w));
      // a code block is wide on purpose: it scrolls inside its own box and the timeline stays still
      await page.evaluate(() => {
        const tl = document.querySelector('[data-testid="timeline"]');
        const pre = document.createElement("pre");
        pre.id = "wide-pre"; pre.style.cssText = "overflow-x:auto;max-width:100%";
        pre.textContent = "x".repeat(400);
        tl.appendChild(pre);
      });
      const inner = await page.evaluate(() => {
        const pre = document.getElementById("wide-pre"), tl = document.querySelector('[data-testid="timeline"]');
        pre.scrollLeft = 60; tl.scrollLeft = 60;
        const r = { pre: pre.scrollLeft > 0, preTouch: getComputedStyle(pre).touchAction, timelineMoved: tl.scrollLeft };
        pre.remove(); tl.scrollLeft = 0;
        return r;
      });
      if (!inner.pre || inner.preTouch !== "auto") errors.push("a wide code block cannot be scrolled inside its own box: " + JSON.stringify(inner));
    }

    step = "send button on a touch screen";
    {
      const send = page.getByTestId("send");
      if (!(await send.isVisible())) errors.push("no send button on a touch screen");
      else {
        if (!(await send.isDisabled())) errors.push("the send button was usable with an empty box");
        const area = page.getByPlaceholder(/^Message/).first();
        await area.fill("hello from the send button");
        if (await send.isDisabled()) errors.push("the send button stayed disabled with text in the box");
        const bb = await send.boundingBox();
        if (!bb || bb.width < 40 - 1 && bb.height < 40 - 1) errors.push("the send button is too small to tap");
        await send.tap();
        await page.getByText("hello from the send button").first().waitFor({ timeout: 5000 });
        if ((await area.inputValue()) !== "") errors.push("the box was not emptied after sending");
        if (!(await send.isDisabled())) errors.push("the send button stayed usable with an empty box");
      }
    }

    step = "install card";
    await page.getByText("☰").first().tap();
    await page.getByText("Add network").waitFor({ timeout: 3000 });
    await page.getByTitle("Settings, admin, sign out").tap();
    await page.getByText("Settings", { exact: true }).tap();
    await page.getByRole("button", { name: "Notifications", exact: true }).tap();
    const card = page.getByTestId("install-app");
    await card.getByText("Install as an app").waitFor({ timeout: 3000 });
    if (await card.getByRole("button", { name: "Install" }).count()) errors.push("an Install button is shown before the browser offered one");
    await page.evaluate(() => {
      const e = new Event("beforeinstallprompt", { cancelable: true });
      e.prompt = async () => { window.__installPrompted = true; };
      e.userChoice = Promise.resolve({ outcome: "accepted" });
      window.dispatchEvent(e);
    });
    await card.getByRole("button", { name: "Install" }).tap();
    await card.getByText("Installing…").waitFor({ timeout: 3000 });
    if (!(await page.evaluate(() => window.__installPrompted))) errors.push("the browser's install dialog was not asked for");
    if (await card.getByRole("button", { name: "Install" }).count()) errors.push("Install is still offered after it was used");
  } catch (e) {
    errors.push(`phone (${step}): ` + e.message.split("\n").slice(0, 12).join(" | "));
  }
  if (shots) await page.screenshot({ path: `${shots}/phone.png` });
  console.log(`${errors.length ? "FAIL" : "ok  "} phone layout and touch${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await ctx.close();
}

// Publishing my picture to IRC networks: a switch in Settings, Appearance.
{
  const errors = [];
  let step = "";
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on("pageerror", e => errors.push(String(e)));
  avatarShareCalls.length = 0;
  await installFixture(page);
  await page.goto(base);
  try {
    step = "shown";
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    await page.getByTitle("Settings, admin, sign out").click();
    await page.getByText("Settings", { exact: true }).click();
    await page.getByText("Appearance", { exact: true }).click();
    const card = page.getByTestId("avatar-sharing");
    await card.getByText("Share my picture").waitFor({ timeout: 5000 });
    await card.getByRole("button", { name: "ON" }).waitFor({ timeout: 3000 });

    step = "switch off";
    await card.getByRole("button", { name: "ON" }).click();
    await card.getByRole("button", { name: "OFF" }).waitFor({ timeout: 3000 });
    if (!avatarShareCalls.some(b => b.share === false)) errors.push("switching off was not sent to the server");

    step = "switch on";
    await card.getByRole("button", { name: "OFF" }).click();
    await card.getByRole("button", { name: "ON" }).waitFor({ timeout: 3000 });
    if (avatarShareCalls.at(-1)?.share !== true) errors.push("switching on was not sent to the server");
  } catch (e) {
    errors.push(`avatar sharing (${step}): ` + e.message.split("\n")[0]);
  }
  await page.close();

  // The server has no PUBLIC_URL: the switch is there but cannot be used, and says why.
  const off = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  off.on("pageerror", e => errors.push(String(e)));
  avatarShareCalls.length = 0;
  await installFixture(off, { shareAvailable: false });
  await off.goto(base);
  try {
    step = "not set up";
    await off.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    await off.getByTitle("Settings, admin, sign out").click();
    await off.getByText("Settings", { exact: true }).click();
    await off.getByText("Appearance", { exact: true }).click();
    const card = off.getByTestId("avatar-sharing");
    await card.getByText(/administrator needs to set PUBLIC_URL/).waitFor({ timeout: 5000 });
    if (!(await card.getByRole("button").isDisabled())) errors.push("the switch can be used although nothing can be published");
  } catch (e) {
    errors.push(`avatar sharing (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} avatar sharing${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await off.close();
}

// /clones and /plainusers: commands from UnrealIRCd modules. Arguments are
// checked before anything is sent, and the replies are shown.
{
  const errors = [];
  let step = "";
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on("pageerror", e => errors.push(String(e)));
  sentCommands.length = 0;
  await installFixture(page);
  await page.goto(base);
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    const box = page.getByPlaceholder(/^Message/).first();
    const say = async t => { await box.fill(t); await box.press("Enter"); };

    step = "no arguments: the module's own help";
    await say("/clones");
    await page.getByText("*** Help on /clones ***").first().waitFor({ timeout: 5000 });
    if (sentCommands.at(-1) !== "CLONES") errors.push("bare /clones sent " + JSON.stringify(sentCommands.at(-1)));
    // The help text is formatted: bold shown as bold, colour as colour, a stray
    // control character gone (not drawn as a box), indentation kept.
    await page.getByText("Lists local clones having two or more sessions").first().waitFor({ timeout: 3000 });
    const look = await page.evaluate(() => {
      const el = t => [...document.querySelectorAll("span")].reverse().find(s => s.textContent === t && !s.querySelector("span")); // the innermost one
      const b = el("Syntax:"), c = el("Lists local clones having two or more sessions"), ex = el(" /clones 2") || [...document.querySelectorAll("span")].find(s => s.textContent.includes(" /clones 2"));
      return {
        bold: b && getComputedStyle(b).fontWeight, colour: c && getComputedStyle(c).color,
        wrap: ex && getComputedStyle(ex.closest("[data-mid]") || ex).whiteSpace,
        indent: ex && ex.textContent.startsWith(" /clones 2"),
        stray: /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(document.body.textContent),
        box: !!(b && b.textContent.includes("\x02")),
      };
    });
    if (!(Number(look.bold) >= 700)) errors.push("bold in the help text was not shown as bold: " + JSON.stringify(look.bold));
    if (look.colour === undefined || /rgb\(0, ?0, ?0\)/.test(look.colour || "") || !look.colour) errors.push("colour in the help text was not applied: " + look.colour);
    if (look.stray) errors.push("a control character is still on the page");
    if (!look.indent || look.wrap !== "pre-wrap") errors.push("the indentation was not kept: " + JSON.stringify(look));
    if (sentCommands.at(-1) !== "CLONES") errors.push("bare /clones sent " + JSON.stringify(sentCommands.at(-1)));
    await say("/clones 1 2 3");
    await page.getByText(/^Usage: \/clones <min-sessions\|nick> \[server\]/).first().waitFor({ timeout: 5000 });
    sentCommands.length = 0;
    step = "bad arguments";
    await say("/clones #ameth");
    await page.getByText(/That is not a nick or a number of sessions/).first().waitFor({ timeout: 5000 });
    await say("/clones 0");
    await page.getByText(/between 1 and 100000/).first().waitFor({ timeout: 5000 });
    if (sentCommands.length) errors.push("something was sent for bad arguments: " + sentCommands.join(" | "));

    step = "a number of sessions";
    await say("/clones 2");
    await page.getByText("139.94.6.85 (AmethBot!amethbot@139.94.6.85)").first().waitFor({ timeout: 5000 });
    await page.getByText("139.94.6.85 (kasabot!kasabot@139.94.6.85)").first().waitFor({ timeout: 3000 });
    await page.getByText("3 clones found").first().waitFor({ timeout: 3000 });
    if (sentCommands.at(-1) !== "CLONES 2") errors.push("sent " + JSON.stringify(sentCommands.at(-1)));

    step = "a nick on another server";
    await say("/clones sig11 hub.test.com");
    await page.waitForTimeout(300);
    if (sentCommands.at(-1) !== "CLONES sig11 hub.test.com") errors.push("sent " + JSON.stringify(sentCommands.at(-1)));

    step = "plainusers";
    await say("/plainusers");
    await page.getByText("[plainusers] Found: sig11").first().waitFor({ timeout: 5000 });
    if (sentCommands.at(-1) !== "PLAINUSERS") errors.push("sent " + JSON.stringify(sentCommands.at(-1)));

    step = "help";
    await say("/help clones");
    await page.getByText(/needs the clones module/).first().waitFor({ timeout: 5000 });
  } catch (e) {
    errors.push(`clones (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} clones and plainusers${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Phone-sized window: the sidebar is a drawer that opens from the menu button
// and closes when a window is picked.
{
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  await installFixture(page);
  await page.goto(base);
  try {
    await page.getByText("☰").first().click({ timeout: 8000 });
    await page.getByText("Add network").waitFor({ timeout: 3000 });
    await page.getByText("houston", { exact: true }).first().click();
    await page.getByText("Add network").waitFor({ state: "hidden", timeout: 3000 });
  } catch (e) {
    errors.push("mobile drawer: " + e.message.split("\n")[0]);
  }
  if (shots) await page.screenshot({ path: `${shots}/mobile.png` });
  console.log(`${errors.length ? "FAIL" : "ok  "} mobile drawer${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}
// /metadata: the command, its answers shown where it was typed, and silence for
// updates nobody asked for.
{
  const errors = [];
  let step = "";
  const openPage = async caps => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.on("pageerror", e => errors.push(String(e)));
    await installFixture(page, caps ? { caps, offered: caps } : {});
    await page.goto(base);
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    await page.getByPlaceholder(/^Message/).first().waitFor({ timeout: 5000 });
    return page;
  };
  const sayOn = async (page, text) => { const b = page.getByPlaceholder(/^Message/).first(); await b.fill(text); await b.press("Enter"); };
  try {
    const caps = "echo-message message-tags draft/message-redaction draft/metadata";
    let page = await openPage(caps);
    sentCommands.length = 0;

    step = "list shows the keys";
    await sayOn(page, "/metadata list");
    await page.getByText("koree avatar = https://irc.test/avatars/me.jpg?v=1").first().waitFor({ timeout: 5000 });
    await page.getByText("koree status [visible-to-all] = away for lunch").first().waitFor({ timeout: 3000 });
    await page.getByText("End of metadata").first().waitFor({ timeout: 3000 });
    if (!sentCommands.includes("METADATA koree LIST")) errors.push("sent: " + JSON.stringify(sentCommands));

    step = "a refused subcommand is explained";
    await sayOn(page, "/metadata get avatar");
    await page.getByText(/Refused: INVALID_SUBCOMMAND GET: invalid metadata subcommand/).first().waitFor({ timeout: 5000 });
    await sayOn(page, "/metadata set secret x");
    await page.getByText(/Refused: KEY_NO_PERMISSION koree secret: You may not set that key/).first().waitFor({ timeout: 5000 });

    step = "set sends the whole value";
    await sayOn(page, "/metadata set note hello there world");
    if (!sentCommands.includes("METADATA koree SET note :hello there world")) errors.push("set sent: " + JSON.stringify(sentCommands.slice(-2)));

    step = "bad input is not sent";
    const before = sentCommands.length;
    await sayOn(page, "/metadata get bad!key");
    await page.getByText(/not a valid key/).first().waitFor({ timeout: 3000 });
    await sayOn(page, "/metadata sub avatar");
    await sayOn(page, "/metadata alice sub avatar");
    await page.getByText(/target must be \*/).first().waitFor({ timeout: 3000 });
    if (sentCommands.length !== before + 1 || sentCommands[before] !== "METADATA * SUB avatar") errors.push("sent after bad input: " + JSON.stringify(sentCommands.slice(before)));

    step = "no arguments say what is on";
    await sayOn(page, "/metadata");
    await page.getByText(/Metadata is on for this network \(draft\/metadata\)/).first().waitFor({ timeout: 3000 });

    step = "raw METADATA is shown too";
    await sayOn(page, "/raw METADATA carol LIST");
    await page.getByText("carol avatar = https://irc.test/avatars/me.jpg?v=1").first().waitFor({ timeout: 5000 });

    step = "updates nobody asked for stay silent";
    await page.waitForTimeout(13000); // the window for answers closes
    await sayOn(page, "/raw MDNOISE");
    await page.getByText("noise done").first().waitFor({ timeout: 5000 });
    if (await page.getByText("bob avatar =").count() || await page.getByText("alice avatar =").count()) errors.push("an unasked update was printed");
    await page.close();

    step = "a network without metadata";
    page = await openPage();
    sentCommands.length = 0;
    await sayOn(page, "/metadata list");
    await page.getByText(/did not agree to IRCv3 metadata/).first().waitFor({ timeout: 3000 });
    if (sentCommands.some(l => /^METADATA/i.test(l))) errors.push("sent METADATA to a network without it");
    await page.close();
  } catch (e) {
    errors.push(`metadata (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} metadata command${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
}

// Moving my own account to the directory: the offer bar, the window and the Settings card.
{
  const errors = [];
  let step = "";
  const open = async (offer, { clear = true } = {}) => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.on("pageerror", e => errors.push(String(e)));
    await installFixture(page, { move: offer });
    if (clear) await page.addInitScript(() => { try { localStorage.removeItem("kc-move-dismissed-u1"); } catch { /* none */ } });
    moveCalls.length = 0;
    await page.goto(base);
    return page;
  };
  const toCard = async page => {
    await page.getByTitle("Settings, admin, sign out").click({ timeout: 8000 });
    await page.getByText("Settings", { exact: true }).click();
    await page.getByRole("button", { name: "Password", exact: true }).click();
    return page.getByTestId("directory-move");
  };
  const offer = { available: true, role_changes: true, role_after: "user", last_local_admin: true };
  try {
    step = "the offer bar and window";
    let page = await open(offer);
    await page.getByTestId("move-banner").getByText("Your account also exists in the directory.").waitFor({ timeout: 8000 });
    await page.getByRole("button", { name: "Move it" }).click();
    const win = page.getByRole("dialog", { name: "Move to your directory account" });
    if (await win.getByText(/passkey/i).count()) errors.push("the move window talks about passkeys, which are kept");
    await win.getByText("Your role becomes user").waitFor({ timeout: 2000 });
    await win.getByText(/last local administrator/).waitFor({ timeout: 2000 });
    const doIt = win.getByRole("button", { name: "Move my account" });
    if (!(await doIt.isDisabled())) errors.push("moving was possible with no passwords");
    await win.getByLabel("Current KoreChat password").fill("wrong");
    await win.getByLabel("Directory password").fill("dir-secret");
    await doIt.click();
    await win.getByRole("alert").getByText("your current KoreChat password is not right").waitFor({ timeout: 4000 });
    if ((await win.getByLabel("Current KoreChat password").inputValue()) !== "" || (await win.getByLabel("Directory password").inputValue()) !== "") errors.push("the passwords stayed in the boxes after a refusal");
    await win.getByLabel("Current KoreChat password").fill("local-secret");
    await win.getByLabel("Directory password").fill("dir-secret");
    await doIt.click();
    await win.getByTestId("move-done").getByText(/signs in with your directory password/).waitFor({ timeout: 4000 });
    const mine = moveCalls.filter(c => c.what === "mine");
    if (mine.length !== 2 || JSON.stringify(mine[1].body) !== JSON.stringify({ local_password: "local-secret", directory_password: "dir-secret" })) errors.push("the move sent: " + JSON.stringify(mine));
    await page.close();

    step = "not now is remembered, Settings still has it";
    page = await open(offer, { clear: false }); // a fresh browser context starts with nothing stored
    await page.getByTestId("move-banner").waitFor({ timeout: 8000 });
    await page.getByRole("button", { name: "Not now" }).click();
    await page.getByTestId("move-banner").waitFor({ state: "hidden", timeout: 2000 });
    await page.goto(base);
    await page.getByTitle("Settings, admin, sign out").waitFor({ timeout: 8000 });
    await page.waitForTimeout(600);
    if (await page.getByTestId("move-banner").count()) errors.push("the bar came back after Not now");
    const card = await toCard(page);
    await card.getByText("Move to your directory account").waitFor({ timeout: 4000 });
    await page.close();

    step = "nothing is shown when there is nothing to offer";
    for (const reason of ["off", "not_found", "already", "not_allowed", "unavailable"]) {
      page = await open({ available: false, reason });
      await page.getByTitle("Settings, admin, sign out").waitFor({ timeout: 8000 });
      await page.waitForTimeout(500);
      if (await page.getByTestId("move-banner").count()) errors.push(`the bar showed for: ${reason}`);
      await page.getByTitle("Settings, admin, sign out").click();
      await page.getByText("Settings", { exact: true }).click();
      await page.getByRole("button", { name: "Password", exact: true }).click();
      await page.getByRole("button", { name: "Change Password" }).waitFor({ timeout: 4000 });
      if (await page.getByTestId("directory-move").count()) errors.push(`the card showed for: ${reason}`);
      await page.close();
    }
  } catch (e) {
    errors.push(`move my account (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} move my account${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
}

// Commands KoreChat does not know go to the server, which answers them.
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  await installFixture(page);
  await page.goto(base);
  const say = async text => { const b = page.getByPlaceholder(/^Message/).first(); await b.fill(text); await b.press("Enter"); };
  let step = "";
  try {
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    await page.getByPlaceholder(/^Message/).first().waitFor({ timeout: 5000 });
    sentCommands.length = 0;

    step = "a module's command";
    await say("/speedtest");
    await page.getByText("Speed test: 1 Gbit/s").first().waitFor({ timeout: 5000 });
    if (!sentCommands.includes("SPEEDTEST")) errors.push("SPEEDTEST was not sent: " + JSON.stringify(sentCommands));

    step = "an unknown command, answered by the server";
    await page.getByText("ameth", { exact: true }).first().click();
    await say("/frobnicate a b");
    await page.getByText("FROBNICATE: Unknown command").first().waitFor({ timeout: 5000 });
    if (!sentCommands.includes("FROBNICATE a b")) errors.push("FROBNICATE a b was not sent: " + JSON.stringify(sentCommands));

    step = "refused commands";
    sentCommands.length = 0;
    await page.getByText("ameth", { exact: true }).first().click();
    await say("/die");
    await page.getByText(/would stop the server/).first().waitFor({ timeout: 5000 });
    await say("/quit bye");
    await page.getByText(/is handled by KoreChat/).first().waitFor({ timeout: 5000 });
    await say("/jion#nothing");
    await page.getByText("Unknown command: /jion#nothing").first().waitFor({ timeout: 5000 });
    await page.waitForTimeout(300);
    if (sentCommands.length) errors.push("something was sent that should have been refused: " + JSON.stringify(sentCommands));

    step = "a path is a message";
    await say("/usr/bin/ls -l");
    await page.getByText("/usr/bin/ls -l").first().waitFor({ timeout: 5000 });
    if (sentCommands.length) errors.push("a path was sent as a command: " + JSON.stringify(sentCommands));
  } catch (e) {
    errors.push(`unknown commands (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} unknown commands${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await page.close();
}

// Passkeys: the settings card and the sign-in button, with a fake device that
// records what the page asks of it.
{
  const errors = [];
  const fakeDevice = ({ supported = true } = {}) => {
    if (!supported) { delete window.PublicKeyCredential; return; }
    const buf = (...n) => new Uint8Array(n).buffer;
    const fail = name => Object.assign(new Error(name), { name });
    window.PublicKeyCredential = function () {};
    window.__pk = { mode: "ok", seen: [] };
    Object.defineProperty(navigator, "credentials", { configurable: true, value: {
      create: async o => {
        const k = o.publicKey;
        window.__pk.seen.push({ create: { challenge: [...new Uint8Array(k.challenge)], userId: [...new Uint8Array(k.user.id)], exclude: k.excludeCredentials.map(c => [...new Uint8Array(c.id)]) } });
        if (window.__pk.mode === "cancel") throw fail("NotAllowedError");
        return { id: "Bw", rawId: buf(7), type: "public-key", response: { clientDataJSON: buf(1, 2), attestationObject: buf(3, 4), getTransports: () => ["internal"] } };
      },
      get: async o => {
        window.__pk.seen.push({ get: { challenge: [...new Uint8Array(o.publicKey.challenge)], hasList: "allowCredentials" in o.publicKey } });
        if (window.__pk.mode === "cancel") throw fail("NotAllowedError");
        return { id: "Bw", rawId: buf(7), type: "public-key", response: { clientDataJSON: buf(1), authenticatorData: buf(2), signature: buf(3), userHandle: buf(65) } };
      },
    } });
  };
  const open = async (passkeys, { supported = true, authed = true, viewport = { width: 1280, height: 900 }, asDirectory = false } = {}) => {
    const page = await browser.newPage({ viewport });
    page.on("pageerror", e => errors.push(String(e)));
    await page.addInitScript(fakeDevice, { supported });
    await installFixture(page, { passkeys, authed });
    if (asDirectory) await page.route("**/api/v1/auth/me", route => route.fulfill({ status: 200, contentType: "application/json",
      body: JSON.stringify({ id: "u2", username: "carol", display_name: "Carol Jones", role: "user", theme: "dark", auth_source: "ldap" }) }));
    passkeyCalls.length = 0;
    await page.goto(base);
    return page;
  };
  const toCard = async page => {
    await page.getByTitle("Settings, admin, sign out").click({ timeout: 8000 });
    await page.getByText("Settings", { exact: true }).click();
    await page.getByRole("button", { name: "Password", exact: true }).click();
    return page.getByTestId("passkeys");
  };
  let step = "";
  try {
    step = "add, rename, remove";
    let state = { available: true, allowed: true, max: 20, list: [], beginError: "that password is not right" };
    let page = await open(state);
    let card = await toCard(page);
    await card.getByText("You have no passkeys yet.").waitFor({ timeout: 5000 });
    await card.getByRole("button", { name: "Add a passkey" }).click();
    await card.getByPlaceholder("Work laptop").fill("My phone");
    await card.locator('input[type="password"]').fill("nope");
    await card.getByRole("button", { name: "Continue" }).click();
    await card.getByRole("alert").getByText("that password is not right").waitFor({ timeout: 5000 });
    if (await card.locator('input[type="password"]').inputValue() !== "") errors.push("the password stayed in the box after a refusal");
    if (passkeyCalls.some(c => c.what === "register-finish")) errors.push("the device was asked after a wrong password");
    state.beginError = "";
    await card.locator('input[type="password"]').fill("right");
    await card.getByRole("button", { name: "Continue" }).click();
    await card.getByTestId("passkey-row").waitFor({ timeout: 5000 });
    await card.getByText("Passkey added.").waitFor({ timeout: 3000 });
    const fin = passkeyCalls.find(c => c.what === "register-finish");
    if (!fin || fin.name !== "My phone") errors.push("name sent: " + JSON.stringify(fin && fin.name));
    const want = { id: "Bw", rawId: "Bw", type: "public-key", response: { clientDataJSON: "AQI", attestationObject: "AwQ", transports: ["internal"] } };
    if (JSON.stringify(fin && fin.answer) !== JSON.stringify(want)) errors.push("answer sent: " + JSON.stringify(fin && fin.answer));
    if (!passkeyCalls.some(c => c.what === "register-begin" && c.body.password === "right")) errors.push("the password was not sent to start");
    const seen = await page.evaluate(() => window.__pk.seen[0].create);
    if (JSON.stringify(seen) !== JSON.stringify({ challenge: [1, 2, 3], userId: [4, 5, 6], exclude: [[7]] })) errors.push("the device was given: " + JSON.stringify(seen));

    await card.getByRole("button", { name: "Rename My phone" }).click();
    await card.getByLabel("Passkey name").fill("Pocket");
    await card.getByRole("button", { name: "Save" }).click();
    await card.getByText("Pocket").waitFor({ timeout: 5000 });
    if (!passkeyCalls.some(c => c.what === "rename" && c.body.name === "Pocket")) errors.push("rename was not sent");
    await card.getByRole("button", { name: "Remove Pocket" }).click();
    await card.getByText("Remove it?").waitFor({ timeout: 3000 });
    await card.getByRole("button", { name: "Keep" }).click();
    if (passkeyCalls.some(c => c.what === "remove")) errors.push("Keep still removed it");
    await card.getByRole("button", { name: "Remove Pocket" }).click();
    await card.getByRole("button", { name: "Remove", exact: true }).click();
    await card.getByText("You have no passkeys yet.").waitFor({ timeout: 5000 });
    if (!passkeyCalls.some(c => c.what === "remove" && c.id === "pk1")) errors.push("remove was not sent");

    step = "cancelled prompt";
    await page.evaluate(() => { window.__pk.mode = "cancel"; });
    const before = passkeyCalls.filter(c => c.what === "register-finish").length;
    await card.getByRole("button", { name: "Add a passkey" }).click();
    await card.locator('input[type="password"]').fill("right");
    await card.getByRole("button", { name: "Continue" }).click();
    await card.getByRole("alert").getByText(/cancelled or timed out/).waitFor({ timeout: 5000 });
    if (passkeyCalls.filter(c => c.what === "register-finish").length !== before) errors.push("a cancelled prompt still sent an answer");
    await page.close();

    step = "a directory account adds a passkey";
    {
      const dstate = { available: true, allowed: true, directory: true, max: 20, list: [], beginError: "that password is not right" };
      const dpage = await open(dstate, { asDirectory: true });
      await dpage.getByTitle("Settings, admin, sign out").click({ timeout: 8000 });
      await dpage.getByText("Settings", { exact: true }).click();
      await dpage.getByRole("button", { name: "Password", exact: true }).click();
      await dpage.getByTestId("directory-password").waitFor({ timeout: 5000 });
      const dcard = dpage.getByTestId("passkeys");
      await dcard.waitFor({ timeout: 5000 });
      if (await dpage.getByText("Current Password").count()) errors.push("a password form is shown to a directory person");
      await dcard.getByText("Your directory password keeps working.").waitFor({ timeout: 3000 });
      await dcard.getByRole("button", { name: "Add a passkey" }).click();
      await dcard.getByText("Your directory password, to confirm it is you").waitFor({ timeout: 3000 });
      await dcard.getByPlaceholder("Work laptop").fill("Carol phone");
      await dcard.locator('input[type="password"]').fill("directory-pass");
      delete dstate.beginError;
      await dcard.getByRole("button", { name: "Continue" }).click();
      await dcard.getByText("Carol phone").waitFor({ timeout: 5000 });
      if (!passkeyCalls.some(c => c.what === "register-begin" && c.body.password === "directory-pass")) errors.push("the directory password was not sent");
      await dpage.close();
    }

    step = "directory account and unavailable";
    for (const [label, st] of [["a directory account while the directory is off", { available: true, allowed: false, max: 20, list: [] }], ["off", { available: false, allowed: true, max: 20, list: [] }]]) {
      page = await open(st);
      await page.getByTitle("Settings, admin, sign out").click({ timeout: 8000 });
      await page.getByText("Settings", { exact: true }).click();
      await page.getByRole("button", { name: "Password", exact: true }).click();
      await page.getByRole("button", { name: "Change Password" }).waitFor({ timeout: 5000 });
      await page.waitForTimeout(500);
      if (await page.getByTestId("passkeys").count()) errors.push(`the card showed for: ${label}`);
      await page.close();
    }

    step = "browser without passkeys";
    page = await open({ available: true, allowed: true, max: 20, list: [] }, { supported: false });
    card = await toCard(page);
    await card.getByText(/cannot make passkeys/).waitFor({ timeout: 5000 });
    if (await card.getByRole("button", { name: "Add a passkey" }).count()) errors.push("Add was offered in a browser that cannot");
    await page.close();

    step = "the limit";
    const full = Array.from({ length: 3 }, (_, i) => ({ id: "k" + i, name: "Key " + i, created_at: "2026-12-06T10:00:00Z", last_used_at: i ? "2026-12-06T11:00:00Z" : null, synced: i === 1 }));
    page = await open({ available: true, allowed: true, max: 3, list: full });
    card = await toCard(page);
    await card.getByText(/most passkeys allowed/).waitFor({ timeout: 5000 });
    if (await card.getByRole("button", { name: "Add a passkey" }).count()) errors.push("Add was offered at the limit");
    if (!(await card.innerText()).includes("never used") || !(await card.innerText()).includes("Key 1 (synced)")) errors.push("rows lack use or sync info");
    await page.close();

    step = "sign-in button";
    page = await open({ available: true, allowed: true, max: 20, list: [] }, { authed: false });
    await page.getByTestId("passkey-signin").click({ timeout: 8000 });
    await page.getByText("houston").first().waitFor({ timeout: 10000 });
    const fl = passkeyCalls.find(c => c.what === "login-finish");
    if (!fl || fl.session !== "S1") errors.push("session sent back: " + JSON.stringify(fl && fl.session));
    const wantIn = { id: "Bw", rawId: "Bw", type: "public-key", response: { clientDataJSON: "AQ", authenticatorData: "Ag", signature: "Aw", userHandle: "QQ" } };
    if (JSON.stringify(fl && fl.answer) !== JSON.stringify(wantIn)) errors.push("sign-in answer: " + JSON.stringify(fl && fl.answer));
    const gotG = await page.evaluate(() => window.__pk.seen.find(x => x.get).get);
    if (JSON.stringify(gotG) !== JSON.stringify({ challenge: [1, 2, 3], hasList: false })) errors.push("the device was asked: " + JSON.stringify(gotG));
    await page.close();

    step = "sign-in refused";
    page = await open({ available: true, allowed: true, max: 20, list: [], loginFails: true }, { authed: false });
    await page.getByTestId("passkey-signin").click({ timeout: 8000 });
    await page.getByText("passkey sign-in failed").waitFor({ timeout: 5000 });
    if (!(await page.getByText("Sign in to your account").count())) errors.push("left the sign-in page after a refusal");
    await page.getByTestId("passkey-signin").waitFor({ timeout: 3000 }); // and can try again
    await page.evaluate(() => { window.__pk.mode = "cancel"; });
    await page.getByTestId("passkey-signin").click();
    await page.getByText(/cancelled or timed out/).waitFor({ timeout: 5000 });
    await page.close();

    step = "sign-in button hidden";
    for (const [label, st, sup] of [["not set up", { available: false, allowed: true, max: 20, list: [] }, true], ["browser cannot", { available: true, allowed: true, max: 20, list: [] }, false]]) {
      page = await open(st, { supported: sup, authed: false });
      await page.getByText("Sign in to your account").waitFor({ timeout: 8000 });
      await page.waitForTimeout(600);
      if (await page.getByTestId("passkey-signin").count()) errors.push(`the passkey button showed when ${label}`);
      await page.close();
    }
  } catch (e) {
    errors.push(`passkeys (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} passkeys${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
}

// A newer build on the server: a bar offers a reload, and nothing reloads by itself.
{
  const errors = [];
  const run = async (name, served) => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on("pageerror", e => errors.push(String(e)));
    await installFixture(page);
    // The page itself loads as built. Only the update check's own request sees `served`.
    await page.route(base + "/", async route => {
      if (route.request().resourceType() === "document") return route.continue();
      const r = await route.fetch();
      return route.fulfill({ response: r, body: served ? served(await r.text()) : await r.text() });
    });
    let loads = 0;
    page.on("load", () => loads++);
    await page.goto(base);
    await page.getByText("ameth", { exact: true }).first().waitFor({ timeout: 8000 });
    return { page, loads: () => loads };
  };
  try {
    let r = await run("same");
    await r.page.waitForTimeout(1500);
    if (await r.page.getByTestId("update-banner").count()) errors.push("the bar showed for the same build");
    await r.page.close();

    r = await run("newer", html => html.replace(/\/assets\/index-[A-Za-z0-9_-]+\.js/, "/assets/index-NEWBUILD.js"));
    const bar = r.page.getByTestId("update-banner");
    await bar.waitFor({ timeout: 5000 });
    if (!/new version/i.test(await bar.innerText())) errors.push("bar text: " + (await bar.innerText()));
    await r.page.waitForTimeout(800);
    if (r.loads() !== 1) errors.push("the page reloaded by itself: " + r.loads());
    await bar.getByRole("button", { name: "Dismiss" }).click();
    if (await bar.count()) errors.push("dismiss did not close the bar");
    await r.page.close();

    r = await run("reload", html => html.replace(/\/assets\/index-[A-Za-z0-9_-]+\.js/, "/assets/index-NEWBUILD.js"));
    await r.page.getByTestId("update-banner").waitFor({ timeout: 5000 });
    await Promise.all([r.page.waitForEvent("load", { timeout: 8000 }), r.page.getByRole("button", { name: "Reload" }).click()]);
    await r.page.close();
  } catch (e) {
    errors.push("update bar: " + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} update bar${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
}
// The Notifications screen on a phone sized screen.
{
  const errors = [];
  let step = "";
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on("pageerror", e => errors.push(String(e)));
  await installFixture(page);
  await page.goto(base);
  try {
    step = "open";
    await page.getByText("☰").first().click({ timeout: 8000 });
    await page.getByText("ameth", { exact: true }).first().click({ button: "right" });
    await page.getByText("Notifications…", { exact: true }).click();
    const dlg = page.getByRole("dialog", { name: "Notifications" });
    await dlg.waitFor({ timeout: 2000 });

    step = "fits the screen";
    await dlg.getByLabel(/^Quiet hours for this channel/).check();
    const box = await dlg.locator("> div").boundingBox();
    if (!box || box.x < 0 || box.x + box.width > 390.5 || box.y < 0 || box.y + box.height > 844.5) errors.push("the screen does not fit: " + JSON.stringify(box));
    const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (over > 0) errors.push("the page slides sideways by " + over);
    await dlg.getByLabel("Quiet hours end").waitFor({ timeout: 2000 });
    const end = await dlg.getByLabel("Quiet hours end").boundingBox();
    if (!end || end.x + end.width > 390) errors.push("the time field runs off the screen: " + JSON.stringify(end));
    if (shots) await page.screenshot({ path: `${shots}/notify-phone.png` });
  } catch (e) {
    errors.push(`phone notifications (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} notifications screen on a phone${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await ctx.close();
}

// The away digest: shown after being away, one tap to a place, dismissed; and on a phone.
const digestPlaces = [
  { network_id: "n1", network_name: "Ameth", target: "#ameth", name: "#ameth", kind: "mention", count: 6, mentions: 2, replies: 0, first_cursor: "1796000000000000.1",
    latest: { nick: "erin", text: "newest line", time: new Date().toISOString() }, lines: [{ nick: "erin", text: "koree can you look at this", time: new Date().toISOString() }] },
  { network_id: "n1", network_name: "Ameth", target: "bob", name: "bob", kind: "dm", count: 2, mentions: 2, replies: 0, first_cursor: "1796000000000000.2",
    latest: { nick: "bob", text: "private note", time: new Date().toISOString() } },
  { network_id: "n1", network_name: "Ameth", target: "#agora", name: "#agora", kind: "channel", count: 40, mentions: 0, replies: 0, first_cursor: "1796000000000000.3",
    latest: { nick: "carol", text: "busy talk", time: new Date().toISOString() } },
];
for (const phone of [false, true]) {
  const errors = [];
  let step = "";
  const ctx = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }
    : { viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on("pageerror", e => errors.push(String(e)));
  await installFixture(page, { digest: { places: digestPlaces, total: 3 } });
  // last seen five hours ago on this device
  await page.addInitScript(() => { if (!localStorage.getItem("kc_last_seen")) localStorage.setItem("kc_last_seen", String(Date.now() - 5 * 3600000)); });
  await page.goto(base);
  try {
    step = "the summary shows after being away";
    const card = page.getByTestId("away-digest");
    await card.waitFor({ timeout: 10000 });
    const text = await card.innerText();
    if (!/Away for 5 hours/.test(text)) errors.push("heading: " + text.slice(0, 80));
    if (!/Mentions and replies[\s\S]*Direct messages[\s\S]*Busiest channels/i.test(text)) errors.push("sections out of order: " + text);
    if (!/koree can you look at this/.test(text)) errors.push("mention line missing");
    if (!/2 mentions/.test(text) || !/40 new/.test(text)) errors.push("counts missing");
    if (phone) {
      const box = await card.boundingBox();
      if (!box || box.x < 0 || box.x + box.width > 390.5 || box.y + box.height > 844.5) errors.push("the sheet does not fit: " + JSON.stringify(box));
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (over > 0) errors.push("the page slides sideways by " + over);
      if (shots) await page.screenshot({ path: `${shots}/digest-phone.png` });
    } else if (shots) await page.screenshot({ path: `${shots}/digest-desktop.png` });

    step = "mark one place read";
    await card.getByRole("button", { name: "Mark #agora read" }).click();
    await page.waitForTimeout(300);
    if (await card.getByText("#agora").count()) errors.push("the place stayed after Mark read");
    if (!markerPuts.some(m => m.target === "#agora")) errors.push("no read marker sent for #agora");

    step = "tap a place";
    await card.getByRole("button", { name: /^bob/ }).click();
    await page.waitForTimeout(500);
    if (phone ? await card.count() : await card.getByText("private note").count()) errors.push("the place stayed after opening it");

    step = "dismiss";
    if (phone) {
      // coming back to the tab after five hours shows the summary again
      await page.evaluate(() => { localStorage.setItem("kc_last_seen", String(Date.now() - 5 * 3600000)); document.dispatchEvent(new Event("visibilitychange")); });
      await card.waitFor({ timeout: 10000 });
    }
    await card.getByRole("button", { name: "Dismiss" }).first().click();
    if (await card.count()) errors.push("dismiss did not close it");

    step = "not away: no summary";
    await page.reload();
    await page.waitForTimeout(2500);
    if (await page.getByTestId("away-digest").count()) errors.push("the summary showed although this device was just open");
  } catch (e) {
    errors.push(`digest ${phone ? "phone" : "desktop"} (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} away digest${phone ? " on a phone" : ""}${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await ctx.close();
}

// Scheduled messages: the clock next to Send, quick choices, /me, refusing commands,
// holding a direct message, and the waiting list. On a computer and on a phone.
for (const phone of [false, true]) {
  const errors = [];
  let step = "";
  const ctx = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }
    : { viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on("pageerror", e => errors.push(String(e)));
  const waiting = [];
  scheduledCalls.length = 0;
  await installFixture(page, { scheduled: waiting });
  await page.goto(base);
  try {
    step = "open a channel";
    if (phone) await page.getByText("☰").first().click({ timeout: 8000 });
    await page.getByText("ameth", { exact: true }).first().click({ timeout: 8000 });
    const box = page.getByPlaceholder(/^Message /);
    await box.waitFor({ timeout: 5000 });
    const clock = page.getByTestId("schedule");
    await clock.waitFor({ timeout: 3000 });
    const cb = await clock.boundingBox();
    if (!cb || cb.width < 32 || cb.height < 32) errors.push("the clock is too small to tap: " + JSON.stringify(cb));
    if (cb && cb.x + cb.width > (phone ? 390 : 1280)) errors.push("the clock is off the screen");

    step = "tomorrow 9:00";
    await box.fill("good morning");
    await clock.click();
    const menu = page.getByTestId("schedule-menu");
    await menu.waitFor({ timeout: 2000 });
    if (phone) {
      const mb = await menu.boundingBox();
      if (!mb || mb.x < 0 || mb.x + mb.width > 390.5) errors.push("the menu does not fit: " + JSON.stringify(mb));
      if (await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) > 0) errors.push("the page slides sideways");
      if (shots) await page.screenshot({ path: `${shots}/schedule-phone.png` });
    } else if (shots) await page.screenshot({ path: `${shots}/schedule-desktop.png` });
    await menu.getByRole("button", { name: "Tomorrow, 9:00 AM" }).click();
    await page.waitForTimeout(400);
    const first = scheduledCalls.find(c => c.method === "POST");
    if (!first) errors.push("nothing was sent to the server");
    else {
      const due = new Date(first.body.due_at), tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
      if (first.body.text !== "good morning" || first.body.target !== "#ameth" || first.body.network_id !== "n1" || first.body.action) errors.push("wrong body: " + JSON.stringify(first.body));
      if (due.getHours() !== 9 || due.getMinutes() !== 0 || due.getDate() !== tomorrow.getDate()) errors.push("not tomorrow at nine: " + first.body.due_at);
      if (!first.body.tz) errors.push("no time zone sent");
    }
    if (await box.inputValue() !== "") errors.push("the box was not cleared after scheduling");
    if (await menu.count()) errors.push("the menu stayed open");

    step = "/me";
    await box.fill("/me waves");
    await clock.click();
    await page.getByTestId("schedule-menu").getByRole("button", { name: "In 1 hour" }).click();
    await page.waitForTimeout(400);
    const act = scheduledCalls.filter(c => c.method === "POST")[1];
    if (!act || act.body.text !== "waves" || act.body.action !== true) errors.push("/me body: " + JSON.stringify(act?.body));

    step = "a command is refused";
    await box.fill("/join #elsewhere");
    await clock.click();
    await page.getByTestId("schedule-menu").getByRole("button", { name: "In 1 hour" }).click();
    await page.getByRole("alert").filter({ hasText: /Only plain messages and \/me/ }).waitFor({ timeout: 2000 });
    if (scheduledCalls.filter(c => c.method === "POST").length !== 2) errors.push("a command was sent to the server");
    if (await box.inputValue() !== "/join #elsewhere") errors.push("the box lost the command");
    await page.getByTestId("schedule-menu").getByRole("button", { name: "Close" }).click();
    await box.fill("");

    step = "a channel has no hold option";
    await box.fill("hi");
    await clock.click();
    if (await page.getByLabel(/Hold it until/).count()) errors.push("the hold option showed for a channel");
    await page.getByTestId("schedule-menu").getByRole("button", { name: "Close" }).click();
    await box.fill("");

    step = "hold a direct message";
    await page.getByText("AmethBot", { exact: true }).first().click({ timeout: 5000 }).catch(async () => {
      if (phone) { await page.getByText("☰").first().click(); await page.getByText("AmethBot", { exact: true }).first().click(); }
    });
    const dmBox = page.getByPlaceholder(/^Message AmethBot/);
    await dmBox.waitFor({ timeout: 5000 });
    await dmBox.fill("welcome back");
    await page.getByTestId("schedule").click();
    const m2 = page.getByTestId("schedule-menu");
    await m2.getByLabel(/Hold it until AmethBot is back/).check();
    await m2.getByLabel("Latest time", { exact: true }).waitFor({ timeout: 2000 });
    await m2.getByLabel("At the latest time").selectOption("drop");
    await m2.getByRole("button", { name: "Tomorrow, 9:00 AM" }).click(); // with a hold this fills the time in
    await m2.getByTestId("schedule-go").click();
    await page.waitForTimeout(400);
    const held = scheduledCalls.filter(c => c.method === "POST")[2];
    if (!held || !held.body.when_back || held.body.on_latest !== "drop" || !held.body.latest_at || Date.parse(held.body.latest_at) <= Date.parse(held.body.due_at)) errors.push("hold body: " + JSON.stringify(held?.body));
    if (held && held.body.target !== "AmethBot") errors.push("hold target: " + held.body.target);

    step = "the waiting list";
    await page.getByTestId("schedule").click();
    await page.getByTestId("schedule-menu").getByRole("button", { name: /^Waiting messages/ }).click();
    const panel = page.getByTestId("waiting-panel");
    await panel.waitFor({ timeout: 2000 });
    const items = panel.getByTestId("waiting-item");
    if (await items.count() !== 3) errors.push("waiting items: " + await items.count());
    if (phone) {
      const pb = await panel.boundingBox();
      if (!pb || pb.x < 0 || pb.x + pb.width > 390.5) errors.push("the list does not fit: " + JSON.stringify(pb));
      if (shots) await page.screenshot({ path: `${shots}/waiting-phone.png` });
    }
    if (!/when AmethBot is back \(dropped at/.test(await items.nth(2).innerText())) errors.push("hold text: " + await items.nth(2).innerText());

    step = "edit, send now, cancel";
    await items.nth(0).getByRole("button", { name: "Edit" }).click();
    await panel.getByLabel("Message", { exact: true }).fill("good morning, team");
    await panel.getByRole("button", { name: "Save" }).click();
    await page.waitForTimeout(300);
    if (!scheduledCalls.some(c => c.method === "PUT" && c.body.text === "good morning, team")) errors.push("edit not sent");
    await items.nth(1).getByRole("button", { name: "Send now" }).click();
    await page.waitForTimeout(300);
    if (!scheduledCalls.some(c => c.method === "SEND")) errors.push("send now not sent");
    await items.nth(1).getByRole("button", { name: "Cancel" }).click();
    await page.waitForTimeout(400);
    if (await items.count() !== 2) errors.push("cancel did not remove it: " + await items.count());
    await panel.getByLabel("Messages missed during downtime").selectOption("send");
    await page.waitForTimeout(300);
    if (!scheduledCalls.some(c => c.path === "/scheduled/settings" && c.body.late_policy === "send")) errors.push("setting not saved");
  } catch (e) {
    errors.push(`schedule ${phone ? "phone" : "desktop"} (${step}): ` + e.message.split("\n")[0]);
  }
  console.log(`${errors.length ? "FAIL" : "ok  "} scheduled messages${phone ? " on a phone" : ""}${errors.length ? "\n  " + errors.join("\n  ") : ""}`);
  if (errors.length) failed = true;
  await ctx.close();
}

await browser.close();
await server.close();
process.exit(failed ? 1 : 0);
