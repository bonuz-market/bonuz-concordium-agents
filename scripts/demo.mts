/**
 * The whole flow, end to end, on Concordium testnet, in the terminal:
 *   bonuz facilitator (fee sponsor) + venue MCP server, then three buyers:
 *     1. Nour  - adult human, bonuz birth certificate     -> booked and paid
 *     2. Kai   - 16-year-old human                         -> refused, nothing paid
 *     3. Nour paying from a wallet that is not its own     -> aborted before settlement
 *   npx tsx scripts/demo.mts            (all three)
 *   npx tsx scripts/demo.mts nour       (one case)
 *   --skip-bonuz                        dev only: skip the bonuz certificate check
 * Writes public/runs/latest[-case].json with every check and CCDExplorer link.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { runDemo, type DemoEvent } from "../src/demo/run.js";

const only = process.argv.slice(2).find((a) => !a.startsWith("--"));
const skipBonuz = process.argv.includes("--skip-bonuz");
const say = (s: string) => console.log(s);

function print(e: DemoEvent) {
  const d = e.data as any;
  switch (e.type) {
    case "ready": return say(`bonuz facilitator (sponsor ${e.sponsor}) and venue up\n`);
    case "case_start": return say(`== ${e.label} (human ${e.human}): agent #${e.tokenId}, pays from ${e.wallet}`);
    case "check": {
      const c = e.check as { name: string; ok: boolean; detail: string; link?: string };
      return say(`   venue ${c.ok ? "PASS" : "FAIL"} ${c.name.padEnd(8)} ${c.detail}${c.link ? `\n                     ${c.link}` : ""}`);
    }
    case "proof_requested": return say(`   venue asks the human for an 18+ proof (anchored ${e.link})`);
    case "payer_check": return say(`   venue ${e.ok ? "PASS" : "FAIL"} payer    sender ${e.sender} ${e.ok ? "is" : "is NOT"} the agent's wallet`);
    case "settled": return say(`   venue PAID              ${e.link}`);
    case "tx_detail": return say(`   chain  ${e.amount} microCCD ${e.sender} -> ${e.to}; sender fee ${e.senderFee}, sponsor ${e.sponsor} fee ${e.sponsorFee}`);
    case "case_end": return say(`   => ${e.booked ? "BOOKED AND PAID" : "REFUSED"}\n`);
    case "buyer_step":
      if (e.step === "payment_requested") return say(`   agent  402: pay ${d.amount} microCCD to ${d.payTo}, fee sponsor ${d.sponsor} -> ${e.ok ? "signing" : "declined"}`);
      if (e.step === "human_proved") return say(`   human  ${e.ok ? "built the zero-knowledge 18+ presentation" : `could not prove: ${d}`}`);
      if (e.step === "book_quest_slot") return say(`   agent  ${e.ok ? `BOOKED ${d.result.booking}` : `not booked: ${JSON.stringify(d.result).slice(0, 160)}`}`);
  }
}

const run = await runDemo({ only, skipBonuz, onEvent: print });
mkdirSync("public/runs", { recursive: true });
const out = { at: new Date().toISOString(), network: "concordium testnet", skipBonuz, ...run };
writeFileSync(`public/runs/latest${only ? `-${only}` : ""}.json`, `${JSON.stringify(out, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)}\n`);
process.exit(0);
