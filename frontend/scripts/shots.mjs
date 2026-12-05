// Screenshots of the populated app, for design review.
// usage: node scripts/shots.mjs <outdir>   (uses the production build)
import { build, preview } from "vite";
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { installFixture } from "./fixture.mjs";

const out = process.argv[2] || "shots";
mkdirSync(out, { recursive: true });
await build({ logLevel: "warn" });
const server = await preview({ preview: { port: 4174, strictPort: true }, logLevel: "warn" });
const browser = await chromium.launch();
for (const [name, vp] of [["desktop", { width: 1280, height: 900 }], ["mobile", { width: 390, height: 844 }]]) {
  for (const theme of ["dark"]) {
    const page = await browser.newPage({ viewport: vp, deviceScaleFactor: 2 });
    await installFixture(page);
    await page.goto("http://localhost:4174");
    await page.getByText("#ameth").first().waitFor({ timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(1200);
    if (name === "mobile") {
      await page.screenshot({ path: `${out}/${name}-chat.png` });
      await page.locator("text=☰").first().click().catch(() => {});
      await page.waitForTimeout(400);
    }
    await page.screenshot({ path: `${out}/${name}-sidebar.png` });
    await page.close();
  }
}
await browser.close();
await server.close();
