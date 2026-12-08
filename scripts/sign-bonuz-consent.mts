/**
 * Sign the bonuz console's AI consent message with an agent's EVM key
 * (console.bonuz.market/create, "agent" key mode). The key stays in .secrets/.
 *   pbpaste | npx tsx scripts/sign-bonuz-consent.mts nour
 * Prints only the signature. Refuses a message that is not a bonuz AI consent
 * for this agent's wallet.
 */
import { readFileSync } from "node:fs";
import { privateKeyToAccount } from "viem/accounts";

const agent = process.argv[2] ?? "nour";
const R = JSON.parse(readFileSync(".secrets/registry.json", "utf8"));
const key = R[agent]?.evmKey as `0x${string}` | undefined;
if (!key) throw new Error(`no EVM key for ${agent}`);
const account = privateKeyToAccount(key);
const message = readFileSync(0, "utf8").replace(/\r\n/g, "\n").trim();
if (!message.startsWith("bonuz AI Genesis\n")) throw new Error("not a bonuz AI Genesis consent message");
if (!message.toLowerCase().includes(`ai wallet: ${account.address.toLowerCase()}`)) {
  throw new Error(`the message does not name this agent's wallet ${account.address}`);
}
console.log(await account.signMessage({ message }));
