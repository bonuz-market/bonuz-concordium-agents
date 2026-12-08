/** Render the thumbnail (16:9, 9:16, 1:1) and the end card to video/*.png with headless Brave. */
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";
import { startUi } from "../src/demo/ui-server.js";

const BROWSER = process.env.CHROMIUM_PATH ?? "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser";
mkdirSync("video", { recursive: true });
const ui = await startUi({ port: 4031 });
const browser = await chromium.launch({ executablePath: BROWSER, headless: true });
const shots = [
  { q: "f=16x9", w: 1920, h: 1080, out: "video/thumbnail-16x9.png" },
  { q: "f=9x16", w: 1080, h: 1920, out: "video/thumbnail-9x16.png" },
  { q: "f=1x1", w: 1080, h: 1080, out: "video/thumbnail-1x1.png" },
  { q: "f=16x9&end=1", w: 1920, h: 1080, out: "video/endcard-16x9.png" },
];
for (const s of shots) {
  const page = await browser.newPage({ viewport: { width: s.w, height: s.h } });
  await page.goto(`http://127.0.0.1:4031/cards.html?${s.q}`);
  await page.waitForFunction(() => document.fonts.status === "loaded");
  await page.waitForTimeout(500);
  await page.screenshot({ path: s.out });
  await page.close();
  console.log(s.out);
}
await browser.close();
ui.close();
process.exit(0);
