/** Run the venue's public checks on one agent (no proof, no payment). Usage: npx tsx scripts/check-agent.mts <tokenId> */
import { checkBadge, checkBonuz, checkRegistry } from "../src/venue/checks.js";
import { closeRegistry } from "../src/registry/registry-mcp.js";

const tokenId = process.argv[2] ?? "1988";
const reg = await checkRegistry(tokenId);
console.log(reg.check);
if (reg.agent) {
  console.log(await checkBadge(reg.agent));
  console.log(await checkBonuz(reg.agent));
}
await closeRegistry();
