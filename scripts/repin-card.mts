/**
 * Rebuild one agent's Agent Card from src/agents.ts, publish it and pin it again.
 * Use it when a card's content changes (for example Nour's bonuz handle).
 *   npx tsx scripts/repin-card.mts nour
 *
 * 1. builds the card with the Concordium badge (registry MCP), writes cards/<agent>.json
 * 2. commits it, pushes the branch and fast-forwards agent-cards to it
 * 3. setAgentURI with the commit-pinned raw URL and the card's SHA-256 (sponsored)
 * 4. for a bonuz AI, sets the "bonuz.id" metadata to its profile URL (sponsored)
 * The previous URI, hash and transactions stay in .secrets/registry.json under `history`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { AGENTS, baseCard, type AgentKey } from "../src/agents.js";
import { txUrl } from "../src/config.js";
import { badgeCard, pinCard, setMetadata, sha256Hex } from "../src/registry/register.js";
import { closeRegistry } from "../src/registry/registry-mcp.js";

const k = process.argv[2] as AgentKey;
if (!k || !(k in AGENTS)) throw new Error("usage: repin-card.mts nour|kai|desk");
const T = JSON.parse(readFileSync(".secrets/testnet.json", "utf8"));
const FILE = ".secrets/registry.json";
const R: Record<string, any> = JSON.parse(readFileSync(FILE, "utf8"));
const spec = AGENTS[k];
const r = R[k];
if (!r?.tokenId) throw new Error(`${k} is not registered yet: run register-agents.mts`);
const owner = T[spec.human].accounts[spec.ownerRole];
const sponsor = T.bonuz.accounts.sponsor;

const savePublic = () => {
  writeFileSync(FILE, JSON.stringify(R, null, 2), { mode: 0o600 });
  const pub = Object.fromEntries(Object.entries(R).map(([key, v]) => [key, {
    tokenId: v.tokenId, tokenAddress: v.tokenAddress, owner: v.owner, agentWallet: v.agentWallet,
    evmAddress: v.evmAddress, agentUri: v.agentUri, cardSha256: v.cardHash,
    txs: Object.fromEntries(Object.entries(v.txs ?? {}).map(([n, h]) => [n, txUrl(h as string)])),
  }]));
  writeFileSync("public/registry.json", `${JSON.stringify(pub, null, 2)}\n`);
};

const base = baseCard(spec, {
  evmAddress: r.evmAddress,
  mcpEndpoint: k === "desk" ? process.env.VENUE_MCP_URL : "https://mcp.bonuz.market/mcp",
});
const { bytes, tokenAddress } = await badgeCard(base, r.owner, r.tokenId, r.agentWallet);
const hash = sha256Hex(bytes);
if (hash === r.cardHash) {
  console.log(`[${k}] card unchanged (${hash}), nothing to pin`);
} else {
  writeFileSync(`cards/${k}.json`, bytes);
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
  git("add", `cards/${k}.json`);
  git("commit", "-qm", `Agent Card for ${k}: ${spec.bonuzHandle ? `bonuz handle @${spec.bonuzHandle}` : "rebuilt"}`);
  const branch = git("rev-parse", "--abbrev-ref", "HEAD");
  git("push", "-q", "origin", `HEAD:refs/heads/${branch}`);
  git("push", "-q", "origin", "HEAD:refs/heads/agent-cards");
  const sha = git("rev-parse", "HEAD");
  const uri = `https://raw.githubusercontent.com/bonuz-market/bonuz-concordium-agents/${sha}/cards/${k}.json`;
  let servedHash = "";
  for (let i = 0; i < 10 && servedHash !== hash; i++) {
    if (i) await new Promise((ok) => setTimeout(ok, 3000));
    const res = await fetch(uri);
    if (res.ok) servedHash = sha256Hex(Buffer.from(await res.arrayBuffer()));
  }
  if (servedHash !== hash) throw new Error(`[${k}] served card hash differs`);
  (r.history ??= []).push({ agentUri: r.agentUri, cardHash: r.cardHash, setAgentURI: r.txs.setAgentURI, metadataBonuzId: r.txs.metadataBonuzId });
  r.txs.setAgentURI = await pinCard(owner, sponsor, r.tokenId, uri, hash);
  r.agentUri = uri; r.cardHash = hash; r.tokenAddress = tokenAddress ?? r.tokenAddress;
  savePublic();
  console.log(`[${k}] card pinned  ${txUrl(r.txs.setAgentURI)}`);
}
if (spec.bonuzHandle) {
  const profile = `https://bonuz.id/ai/${spec.bonuzHandle}`;
  if (r.bonuzIdMetadata !== profile) {
    r.txs.metadataBonuzId = await setMetadata(owner, sponsor, r.tokenId, "bonuz.id", profile);
    r.bonuzIdMetadata = profile;
    savePublic();
    console.log(`[${k}] metadata bonuz.id = ${profile}  ${txUrl(r.txs.metadataBonuzId)}`);
  }
}
await closeRegistry();
process.exit(0);
