/**
 * Record the live demo page as a video, headless, with Brave (any Chromium):
 * CDP screencast frames -> ffmpeg. Frame 0 of the final film is the branded
 * thumbnail (video/thumbnail-16x9.png), never black.
 *   npx tsx scripts/record-demo.mts [--skip-bonuz]
 * Output: video/recording.mp4 (the live run) and video/bonuz-concordium-demo.mp4.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { startUi } from "../src/demo/ui-server.js";

const BROWSER = process.env.CHROMIUM_PATH ?? "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser";
const skipBonuz = process.argv.includes("--skip-bonuz");
const FR = join("video", "frames");
rmSync(FR, { recursive: true, force: true });
mkdirSync(FR, { recursive: true });

let runJson = "";
const ui = await startUi({ port: 4030, skipBonuz, onDone: (run) => (runJson = JSON.stringify({ at: new Date().toISOString(), skipBonuz, ...run }, null, 2)) });
const browser = await chromium.launch({ executablePath: BROWSER, headless: true });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
await page.goto("http://127.0.0.1:4030/");
await page.waitForFunction(() => (window as any).__ready && document.fonts.status === "loaded");
await page.waitForTimeout(800);

const cdp = await page.context().newCDPSession(page);
const frames: { file: string; t: number }[] = [];
cdp.on("Page.screencastFrame", async (f: any) => {
  const file = join(FR, `${String(frames.length).padStart(6, "0")}.jpg`);
  writeFileSync(file, Buffer.from(f.data, "base64"));
  frames.push({ file, t: f.metadata.timestamp });
  await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
});
await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });
await page.waitForTimeout(1500);
await fetch("http://127.0.0.1:4030/start", { method: "POST" });
await page.waitForFunction(() => (window as any).__done === true, null, { timeout: 600_000, polling: 500 });
await page.waitForTimeout(5000);
await cdp.send("Page.stopScreencast");
const end = Date.now() / 1000;
await browser.close();
ui.close();

// Variable frame times -> a concat list with durations -> 30 fps.
const lines: string[] = [];
frames.forEach((f, i) => {
  const next = i + 1 < frames.length ? frames[i + 1].t : end;
  lines.push(`file '${f.file.replace("video/", "")}'`, `duration ${Math.max(0.001, next - f.t).toFixed(3)}`);
});
lines.push(`file '${frames.at(-1)!.file.replace("video/", "")}'`);
writeFileSync("video/frames.txt", lines.join("\n"));
execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", "video/frames.txt", "-vf", "fps=30,format=yuv420p", "-c:v", "libx264", "-crf", "18", "video/recording.mp4"], { stdio: "inherit" });
if (runJson) writeFileSync("public/runs/latest.json", `${runJson}\n`);
console.log(`recorded ${frames.length} frames -> video/recording.mp4`);

if (existsSync("video/thumbnail-16x9.png") && existsSync("video/endcard-16x9.png")) {
  // 3 s thumbnail (frame 0), the live run, 6 s end card. Silent: the voice-over goes on top.
  execFileSync("ffmpeg", ["-y", "-loglevel", "error",
    "-loop", "1", "-t", "3", "-framerate", "30", "-i", "video/thumbnail-16x9.png",
    "-i", "video/recording.mp4",
    "-loop", "1", "-t", "6", "-framerate", "30", "-i", "video/endcard-16x9.png",
    "-filter_complex", "[0:v]scale=1920:1080,format=yuv420p,setsar=1[a];[1:v]scale=1920:1080,format=yuv420p,setsar=1[b];[2:v]scale=1920:1080,format=yuv420p,setsar=1[c];[a][b][c]concat=n=3:v=1:a=0[v]",
    "-map", "[v]", "-c:v", "libx264", "-crf", "18", "-r", "30", "-movflags", "+faststart", "video/bonuz-concordium-demo.mp4"], { stdio: "inherit" });
  console.log("-> video/bonuz-concordium-demo.mp4");
}
process.exit(0);
