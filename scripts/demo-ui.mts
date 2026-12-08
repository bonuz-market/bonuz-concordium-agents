/**
 * The demo as a live web page: npx tsx scripts/demo-ui.mts, open
 * http://127.0.0.1:4030 and press Enter here (or POST /start) to run it.
 */
import { writeFileSync } from "node:fs";
import { startUi } from "../src/demo/ui-server.js";

const skipBonuz = process.argv.includes("--skip-bonuz");
await startUi({
  port: 4030,
  skipBonuz,
  onDone: (run) => {
    writeFileSync("public/runs/latest.json", `${JSON.stringify({ at: new Date().toISOString(), skipBonuz, ...run }, null, 2)}\n`);
    console.log("done. public/runs/latest.json written");
  },
});
console.log("open http://127.0.0.1:4030 then press Enter to start");
process.stdin.once("data", () => fetch("http://127.0.0.1:4030/start", { method: "POST" }));
