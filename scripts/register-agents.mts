/**
 * Register the three demo agents in Concordium's CIS-8004 Agent Registry and
 * link each one fully (card, badge, pay wallet, EVM wallet, bonuz ID).
 * Every transaction is sponsored by bonuz. Re-runnable: each step is skipped
 * once it is recorded in .secrets/registry.json.
 *   npx tsx scripts/register-agents.mts
 */
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { AGENTS, baseCard, type AgentKey } from "../src/agents.js";
import { txUrl } from "../src/config.js";
import { badgeCard, linkEvmWallet, pinCard, registerAgent, setAgentWallet, setMetadata, sha256Hex } from "../src/registry/register.js";
import { closeRegistry } from "../src/registry/registry-mcp.js";

const T = JSON.parse(readFileSync(".secrets/testnet.json", "utf8"));
const FILE = ".secrets/registry.json";
const R: Record<string, any> = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {};
const save = () => {
  writeFileSync(FILE, JSON.stringify(R, null, 2), { mode: 0o600 });
  const pub = Object.fromEntries(Object.entries(R).map(([k, v]) => [k, {
    tokenId: v.tokenId, tokenAddress: v.tokenAddress, owner: v.owner, agentWallet: v.agentWallet,
    evmAddress: v.evmAddress, agentUri: v.agentUri, cardSha256: v.cardHash,
    txs: Object.fromEntries(Object.entries(v.txs ?? {}).map(([n, h]) => [n, txUrl(h as string)])),
  }]));
  writeFileSync("public/registry.json", `${JSON.stringify(pub, null, 2)}\n`);
};
const sponsor = T.bonuz.accounts.sponsor;
const keys: AgentKey[] = ["nour", "kai", "desk"];
const VENUE_MCP = process.env.VENUE_MCP_URL;

for (const k of keys) {
  const spec = AGENTS[k];
  const owner = T[spec.human].accounts[spec.ownerRole];
  const r = (R[k] ??= { owner: owner.address, agentWallet: T[spec.human].accounts[spec.walletRole].address, txs: {} });
  if (k !== "desk" && !r.evmKey) {
    r.evmKey = generatePrivateKey();
    r.evmAddress = privateKeyToAccount(r.evmKey).address.toLowerCase();
  }
  save();
  if (!r.tokenId) {
    const { tokenId, tx } = await registerAgent(owner, sponsor);
    r.tokenId = tokenId; r.txs.register = tx; save();
    console.log(`[${k}] registered token ${tokenId}  ${txUrl(tx)}`);
  }
}

// Cards: build with badge, write, one commit + push, pin by commit-pinned raw URL.
const needCards = keys.filter((k) => !R[k].txs.setAgentURI);
if (needCards.length) {
  mkdirSync("cards", { recursive: true });
  for (const k of needCards) {
    const spec = AGENTS[k]; const r = R[k];
    const base = baseCard(spec, { evmAddress: r.evmAddress, mcpEndpoint: k === "desk" ? VENUE_MCP : "https://mcp.bonuz.market/mcp" });
    const { bytes, tokenAddress } = await badgeCard(base, r.owner, r.tokenId, r.agentWallet);
    writeFileSync(`cards/${k}.json`, bytes);
    r.cardHash = sha256Hex(bytes); r.tokenAddress = tokenAddress ?? r.tokenAddress; save();
  }
  // main is PR-only; cards are served from commit-pinned raw URLs on the agent-cards branch.
  execSync(`git add cards public/registry.json && (git diff --cached --quiet || git commit -qm "Agent Cards for ${needCards.join(", ")}") && git push -q origin HEAD:refs/heads/agent-cards`, { stdio: "inherit" });
  const sha = execSync("git rev-parse HEAD").toString().trim();
  for (const k of needCards) {
    const r = R[k];
    r.agentUri = `https://raw.githubusercontent.com/bonuz-market/bonuz-concordium-agents/${sha}/cards/${k}.json`;
    const served = Buffer.from(await (await fetch(r.agentUri)).arrayBuffer());
    if (sha256Hex(served) !== r.cardHash) throw new Error(`[${k}] served card hash differs`);
    r.txs.setAgentURI = await pinCard(T[AGENTS[k].human].accounts[AGENTS[k].ownerRole], sponsor, r.tokenId, r.agentUri, r.cardHash);
    save();
    console.log(`[${k}] card pinned  ${txUrl(r.txs.setAgentURI)}`);
  }
}

for (const k of keys) {
  const spec = AGENTS[k]; const r = R[k];
  const owner = T[spec.human].accounts[spec.ownerRole];
  const wallet = T[spec.human].accounts[spec.walletRole];
  if (!r.txs.setAgentWallet && wallet.address !== owner.address) {
    r.txs.setAgentWallet = await setAgentWallet(owner, sponsor, r.tokenId, wallet); save();
    console.log(`[${k}] agent wallet set  ${txUrl(r.txs.setAgentWallet)}`);
  }
  if (r.evmKey && !r.txs.cis8Register) {
    const { bindTx, refTx } = await linkEvmWallet(owner, sponsor, r.tokenId, r.evmKey);
    r.txs.cis8Register = bindTx; r.txs.setExternalReference = refTx; save();
    console.log(`[${k}] EVM wallet ${r.evmAddress} bound (CIS-8)  ${txUrl(bindTx)}`);
  }
  if (spec.bonuzHandle && !r.txs.metadataBonuzId) {
    r.txs.metadataBonuzId = await setMetadata(owner, sponsor, r.tokenId, "bonuz.id", `https://bonuz.id/ai/${spec.bonuzHandle}`);
    save();
    console.log(`[${k}] metadata bonuz.id  ${txUrl(r.txs.metadataBonuzId)}`);
  }
}
await closeRegistry();
console.log(JSON.stringify(Object.fromEntries(keys.map((k) => [k, { tokenId: R[k].tokenId, tokenAddress: R[k].tokenAddress }]))));
process.exit(0);
