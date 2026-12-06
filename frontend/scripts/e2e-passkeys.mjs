// End-to-end passkeys: the real Go server, a real (throwaway) Postgres database
// and a real browser with Chrome's virtual authenticator. Nothing is faked on
// the server side, so this checks the whole path: the page's encoding, the
// server's WebAuthn checks, the session cookie and the stored credential.
//
// Run through scripts/e2e-passkeys.sh at the repository root, which makes the
// database and builds the server. Needs E2E_SERVER and E2E_DB.
import { build, preview } from "vite";
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const serverBin = process.env.E2E_SERVER, dbUrl = process.env.E2E_DB;
if (!serverBin || !dbUrl) { console.error("E2E_SERVER and E2E_DB are required; use scripts/e2e-passkeys.sh"); process.exit(2); }
if (!/@(127\.0\.0\.1|localhost)[:/]/.test(dbUrl)) { console.error("refusing to run against a database that is not on this machine"); process.exit(2); }

const WEB = 4181, GO = 18081;
const base = `http://localhost:${WEB}`;
const PW = "correct horse battery";
const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };

const keysDir = mkdtempSync(join(tmpdir(), "kc-e2e-"));
const logs = [];
const go = spawn(serverBin, [], {
  env: { ...process.env, HTTP_ADDR: `127.0.0.1:${GO}`, DATABASE_URL: dbUrl, JWT_SECRET: "e2e-secret-e2e-secret-e2e-secret-0123456789",
    PUBLIC_URL: base, PUSH_ENABLED: "false", PUSH_KEY_DIR: keysDir, COOKIE_SECURE: "false", SERVER_NAME: "e2e.test" },
});
go.stdout.on("data", d => logs.push(String(d)));
go.stderr.on("data", d => logs.push(String(d)));
let exited = false;
go.on("exit", () => { exited = true; });

let web, browser;
const cleanup = async () => {
  try { if (browser) await browser.close(); } catch { /* closing */ }
  try { if (web) await web.close(); } catch { /* closing */ }
  if (!exited) go.kill();
  rmSync(keysDir, { recursive: true, force: true });
};

try {
  for (let i = 0; i < 100 && !exited; i++) {
    try { const r = await fetch(`http://127.0.0.1:${GO}/health`); if (r.ok) break; } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 100));
  }
  if (exited) throw new Error("the server stopped:\n" + logs.join(""));
  check(logs.join("").includes("passkeys: sign-in with a passkey is on for localhost"), "the server turned passkeys on for localhost");

  process.env.KC_BACKEND = `http://127.0.0.1:${GO}`;
  await build({ logLevel: "warn" });
  web = await preview({ preview: { port: WEB, strictPort: true, host: "localhost" }, logLevel: "warn" });

  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", { options: {
    protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  const creds = async () => (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials;
  const me = () => page.evaluate(async () => { const r = await fetch("/api/v1/auth/me", { credentials: "include" }); return r.ok ? (await r.json()).username : null; });

  // A first account, then sign out so the sign-in page is what loads.
  await page.goto(base);
  const setup = await page.request.post(`${base}/api/v1/setup`, { data: { username: "admin", password: PW, display_name: "Admin" } });
  check(setup.status() === 201, "the first account was created");
  await page.request.post(`${base}/api/v1/auth/logout`);

  // No passkey yet: the button is offered, but there is nothing to use.
  await page.goto(base);
  await page.getByTestId("passkey-signin").waitFor({ timeout: 8000 });
  check(true, "the sign-in page offers a passkey button");

  // Password sign-in, then add a passkey in Settings.
  await page.getByPlaceholder("your username").fill("admin");
  await page.locator('input[type="password"]').fill(PW);
  await page.getByRole("button", { name: "Sign In", exact: true }).click();
  await page.getByTitle("Settings, admin, sign out").waitFor({ timeout: 10000 });
  await page.getByTitle("Settings, admin, sign out").click();
  await page.getByText("Settings", { exact: true }).click();
  await page.getByRole("button", { name: "Password", exact: true }).click();
  const card = page.getByTestId("passkeys");
  await card.waitFor({ timeout: 5000 });
  check(await card.getByText("You have no passkeys yet.").count() === 1, "settings show no passkeys at first");

  await card.getByRole("button", { name: "Add a passkey" }).click();
  await card.getByPlaceholder("Work laptop").fill("Test key");
  await card.getByRole("button", { name: "Continue" }).waitFor();
  check(await card.getByRole("button", { name: "Continue" }).isDisabled(), "adding needs the password first");
  await card.locator('input[type="password"]').fill("wrong password");
  await card.getByRole("button", { name: "Continue" }).click();
  await card.getByRole("alert").getByText("that password is not right").waitFor({ timeout: 5000 });
  check((await creds()).length === 0, "a wrong password made no passkey");

  await card.locator('input[type="password"]').fill(PW);
  await card.getByRole("button", { name: "Continue" }).click();
  await card.getByTestId("passkey-row").waitFor({ timeout: 8000 });
  check(await card.getByTestId("passkey-row").getByText("Test key").count() === 1, "the passkey is listed with its name");
  const made = await creds();
  check(made.length === 1 && made[0].isResidentCredential && made[0].rpId === "localhost", "the device holds one discoverable passkey for localhost");

  // Sign out, then sign in with the passkey alone: no name, no password.
  await page.request.post(`${base}/api/v1/auth/logout`);
  check(await me() === null, "signed out");
  await page.goto(base);
  await page.getByTestId("passkey-signin").click();
  await page.getByTitle("Settings, admin, sign out").waitFor({ timeout: 10000 });
  check(await me() === "admin", "signing in with the passkey gives a session for admin");
  const after1 = (await creds())[0].signCount;

  // And again, to show the counter moves and nothing is single-use by mistake.
  await page.request.post(`${base}/api/v1/auth/logout`);
  await page.goto(base);
  await page.getByTestId("passkey-signin").click();
  await page.getByTitle("Settings, admin, sign out").waitFor({ timeout: 10000 });
  const after2 = (await creds())[0].signCount;
  check(after2 > after1, `the device's counter went up (${after1} -> ${after2})`);

  // A device that cannot verify the person is refused by the browser, with a reason.
  await page.request.post(`${base}/api/v1/auth/logout`);
  await page.goto(base);
  await cdp.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified: false });
  await page.getByTestId("passkey-signin").click();
  await page.getByText(/cancelled or timed out|PIN, fingerprint or face/).first().waitFor({ timeout: 10000 });
  check(await me() === null, "without user verification there is no session");
  await cdp.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified: true });

  // Remove the passkey in Settings; the device still holds it, but the server no longer knows it.
  await page.getByTestId("passkey-signin").click();
  await page.getByTitle("Settings, admin, sign out").waitFor({ timeout: 10000 });
  await page.getByTitle("Settings, admin, sign out").click();
  await page.getByText("Settings", { exact: true }).click();
  await page.getByRole("button", { name: "Password", exact: true }).click();
  await card.getByRole("button", { name: "Rename Test key" }).click();
  await card.getByLabel("Passkey name").fill("Renamed key");
  await card.getByRole("button", { name: "Save" }).click();
  await card.getByText("Renamed key").waitFor({ timeout: 5000 });
  check(true, "the passkey was renamed");
  await card.getByRole("button", { name: "Remove Renamed key" }).click();
  await card.getByRole("button", { name: "Remove", exact: true }).click();
  await card.getByText("You have no passkeys yet.").waitFor({ timeout: 5000 });
  check((await creds()).length === 1, "the device still holds the key after removal on the server");

  await page.request.post(`${base}/api/v1/auth/logout`);
  await page.goto(base);
  await page.getByTestId("passkey-signin").click();
  await page.getByText("passkey sign-in failed").waitFor({ timeout: 8000 });
  check(await me() === null, "a removed passkey no longer signs in");

  // Nothing secret was printed by the server.
  const log = logs.join("");
  check(!log.includes(PW), "the password is not in the server log");
  check(!log.includes((await creds())[0].credentialId), "the credential id is not in the server log");
  check(errors.length === 0, "no page errors" + (errors.length ? ": " + errors.join(" | ") : ""));
} catch (e) {
  check(false, "the run finished: " + String(e && e.message || e).split("\n")[0]);
  console.log(logs.join("").split("\n").slice(-15).join("\n"));
} finally {
  await cleanup();
}
process.exit(failures.length ? 1 : 0);
