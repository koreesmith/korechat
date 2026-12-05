// Smoke test: build the app, serve the production bundle, and load it in a
// real browser with the API mocked. Checks that each top-level screen mounts
// without runtime errors. Screenshots go to SMOKE_SHOTS when set.
import { build, preview } from "vite";
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { installFixture } from "./fixture.mjs";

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
await browser.close();
await server.close();
process.exit(failed ? 1 : 0);
