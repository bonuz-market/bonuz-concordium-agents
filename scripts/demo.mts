/**
 * The whole flow, end to end, on Concordium testnet:
 *   bonuz facilitator (fee sponsor) + venue MCP server, then three buyers:
 *     1. Nour  - adult human, bonuz birth certificate     -> booked and paid
 *     2. Kai   - 16-year-old human                         -> refused, nothing paid
 *     3. Nour paying from a wallet that is not its own     -> aborted before settlement
 *   npx tsx scripts/demo.mts            (all three)
 *   npx tsx scripts/demo.mts nour       (one case)
 * Writes public/runs/latest.json with every check and CCDExplorer link.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { startFacilitator } from "../src/x402/facilitator.js";
import { startVenue } from "../src/venue/server.js";
import { runBuyer, type BuyerStep } from "../src/agent/buyer.js";
import { accountUrl } from "../src/config.js";
import { closeRegistry } from "../src/registry/registry-mcp.js";

const T = JSON.parse(readFileSync(".secrets/testnet.json", "utf8"));
const R = JSON.parse(readFileSync(".secrets/registry.json", "utf8"));
const only = process.argv.slice(2).find((a) => !a.startsWith("--"));
const skipBonuz = process.argv.includes("--skip-bonuz");
const events: unknown[] = [];
const say = (s: string) => console.log(s);

const fac = await startFacilitator(T.bonuz.accounts.sponsor, 4022, {
  onSettled: (e) => events.push({ type: "facilitator_settled", ...e }),
});
const venue = await startVenue({
  venue: T.bonuz.accounts.venue,
  facilitatorUrl: "http://127.0.0.1:4022",
  port: 4021,
  skipBonuz,
  onEvent: (e) => {
    events.push({ at: new Date().toISOString(), ...e });
    if (e.type === "check") {
      const c = e.check as { name: string; ok: boolean; detail: string; link?: string };
      say(`   venue ${c.ok ? "PASS" : "FAIL"} ${c.name.padEnd(8)} ${c.detail}${c.link ? `\n                     ${c.link}` : ""}`);
    } else if (e.type === "proof_requested") say(`   venue asks the human for an 18+ proof (anchored ${e.link})`);
    else if (e.type === "payer_check") say(`   venue ${e.ok ? "PASS" : "FAIL"} payer    sender ${e.sender} ${e.ok ? "is" : "is NOT"} the agent's wallet`);
    else if (e.type === "settled") say(`   venue PAID              ${e.link}`);
  },
});
say(`bonuz facilitator (sponsor ${T.bonuz.accounts.sponsor.address}) and venue up at ${venue.url}\n`);

const cases = [
  { id: "nour", label: "Nour (bonuz AI, adult human)", tokenId: R.nour.tokenId, wallet: T.adult.accounts.agentWallet, human: T.adult },
  { id: "kai", label: "Kai (human is 16)", tokenId: R.kai.tokenId, wallet: T.minor.accounts.agentWallet, human: T.minor },
  { id: "nour-wrong-wallet", label: "Nour paying from a wallet that is not its registered one", tokenId: R.nour.tokenId, wallet: T.adult.accounts.owner, human: T.adult },
].filter((c) => !only || c.id === only);

const results: Record<string, BuyerStep[]> = {};
for (const c of cases) {
  say(`== ${c.label}: agent #${c.tokenId}, pays from ${c.wallet.address}`);
  results[c.id] = await runBuyer({
    name: c.id,
    tokenId: c.tokenId,
    wallet: c.wallet,
    parent: { seedPhrase: c.human.seedPhrase, identityIndex: 0, credNumber: 0, idObject: c.human.identity },
    venueUrl: venue.url,
    onStep: (s) => {
      if (s.step === "payment_requested") say(`   agent  402: pay ${(s.data as any).amount} microCCD to ${(s.data as any).payTo}, fee sponsor ${(s.data as any).sponsor} -> ${s.ok ? "signing" : "declined"}`);
      if (s.step === "human_proved") say(`   human  ${s.ok ? "built the zero-knowledge 18+ presentation" : `could not prove: ${s.data}`}`);
      if (s.step === "book_quest_slot") say(`   agent  ${s.ok ? `BOOKED ${(s.data as any).result.booking}` : `not booked: ${JSON.stringify((s.data as any).result).slice(0, 200)}`}`);
    },
  });
  const last = results[c.id].at(-1)!;
  say(`   => ${last.step === "book_quest_slot" && last.ok ? "BOOKED AND PAID" : "REFUSED"}\n`);
}

mkdirSync("public/runs", { recursive: true });
const run = { at: new Date().toISOString(), network: "concordium testnet", sponsor: accountUrl(T.bonuz.accounts.sponsor.address), venue: accountUrl(T.bonuz.accounts.venue.address), results, events };
writeFileSync(`public/runs/latest${only ? `-${only}` : ""}.json`, `${JSON.stringify(run, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)}\n`);
venue.server.close(); fac.close(); await closeRegistry();
process.exit(0);
