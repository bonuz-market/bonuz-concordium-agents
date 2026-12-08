/**
 * Burn the subtitles in video/captions.json into the demo film, and write an .srt next to it.
 * Each subtitle is rendered once as a transparent 1920x1080 PNG (Brave, headless) and laid
 * over its time range, so no ffmpeg text filters are needed. Frame 0 stays the clean thumbnail.
 *   npx tsx scripts/caption-video.mts
 * In:  video/bonuz-concordium-demo.mp4, video/captions.json
 * Out: video/bonuz-concordium-demo-subtitled.mp4, video/bonuz-concordium-demo.srt
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

const BROWSER = process.env.CHROMIUM_PATH ?? "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser";
const IN = "video/bonuz-concordium-demo.mp4";
const OUT = "video/bonuz-concordium-demo-subtitled.mp4";
const caps: { from: number; to: number; text: string }[] = JSON.parse(readFileSync("video/captions.json", "utf8"));
if (caps.some((c) => c.from <= 0)) throw new Error("frame 0 is the thumbnail: start every subtitle after 0");

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const dir = join("video", "captions");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });

const browser = await chromium.launch({ executablePath: BROWSER, headless: true });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
for (const [i, c] of caps.entries()) {
  await page.setContent(`<!doctype html><html><head>
<link href="https://fonts.googleapis.com/css2?family=Urbanist:wght@600&display=swap" rel="stylesheet">
<style>
  html, body { margin: 0; width: 1920px; height: 1080px; background: transparent; }
  .cap { position: absolute; left: 50%; bottom: 16px; transform: translateX(-50%); max-width: 1640px; width: max-content;
    padding: 14px 30px; border-radius: 18px; background: rgba(8, 8, 12, 0.86); border: 1px solid rgba(255, 163, 78, 0.55);
    box-shadow: 0 0 28px rgba(206, 9, 255, 0.25); color: #fff; text-align: center;
    font: 600 34px/1.28 Urbanist, Inter, system-ui, sans-serif; letter-spacing: -0.2px; }
</style></head><body><div class="cap">${esc(c.text)}</div></body></html>`);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(dir, `${i}.png`), omitBackground: true });
}
await browser.close();

const inputs = caps.flatMap((_, i) => ["-i", join(dir, `${i}.png`)]);
let chain = "[0:v]";
const filters = caps.map((c, i) => {
  const out = i === caps.length - 1 ? "[v]" : `[v${i}]`;
  const f = `${chain}[${i + 1}:v]overlay=0:0:enable='between(t,${c.from},${c.to})'${out}`;
  chain = out;
  return f;
});
execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", IN, ...inputs, "-filter_complex", filters.join(";"),
  "-map", "[v]", "-map", "0:a?", "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart", OUT], { stdio: "inherit" });

const ts = (s: number) => {
  const ms = Math.round(s * 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(Math.floor(ms / 3_600_000))}:${p(Math.floor(ms / 60_000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};
writeFileSync("video/bonuz-concordium-demo.srt", caps.map((c, i) => `${i + 1}\n${ts(c.from)} --> ${ts(c.to)}\n${c.text}\n`).join("\n"));
rmSync(dir, { recursive: true, force: true });
console.log(`-> ${OUT} and video/bonuz-concordium-demo.srt`);
