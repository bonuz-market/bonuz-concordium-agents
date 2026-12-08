/**
 * What a venue's agent checks about a buyer agent before it takes its money.
 * Every check reads a public source; nothing the buyer says about itself is
 * trusted.
 *
 *   registry     CIS-8004 agent_of: exists, Active, owner, agentWallet
 *   badge        Concordium's own badge checker (check_badge): card fetched,
 *                SHA-256 equals the on-chain hash, owner + contracts match
 *   adult        Verify & Access V1: the OWNER account's identity proves 18+
 *                (zero-knowledge, anchored request + audit record) - see
 *                src/badge/age-proof.ts; run by the venue server per booking
 *   bonuz        the bonuz birth certificate named in the card: verify_ai on
 *                mcp.bonuz.market says verified, and the certificate's AI
 *                wallet IS the EVM key the agent's owner bound in CIS-8
 *   payer        at payment time: the x402 sender is the agent's agentWallet
 */

import { createHash } from "node:crypto";
import { keccak256 } from "viem";
import { registry } from "../registry/registry-mcp.js";

export type CheckName = "registry" | "badge" | "adult" | "bonuz" | "payer";

export interface Check {
  name: CheckName;
  ok: boolean;
  detail: string;
  link?: string;
}

export interface AgentRecord {
  token_id: string;
  token_address: string;
  owner_account: string;
  agent_uri: string | null;
  metadata_hash_hex: string | null;
  agent_wallet: string | null;
  status: "Active" | "Revoked";
  external_reference: null | {
    kind: string;
    key?: { namespace: string; key_type: string; public_key_hex: string };
  };
}

export async function checkRegistry(tokenId: string): Promise<{ check: Check; agent?: AgentRecord }> {
  const agent = await registry<AgentRecord | null>("agent_of", { token_id: tokenId });
  if (!agent) return { check: { name: "registry", ok: false, detail: `no agent #${tokenId} in the CIS-8004 registry` } };
  if (agent.status !== "Active") {
    return { agent, check: { name: "registry", ok: false, detail: `agent #${tokenId} is ${agent.status}` } };
  }
  if (!agent.agent_wallet) {
    return { agent, check: { name: "registry", ok: false, detail: `agent #${tokenId} has no agentWallet to pay from` } };
  }
  return {
    agent,
    check: {
      name: "registry",
      ok: true,
      detail: `agent #${tokenId} Active, owner ${short(agent.owner_account)}, pays from ${short(agent.agent_wallet)}`,
    },
  };
}

export async function checkBadge(agent: AgentRecord): Promise<Check> {
  const r = await registry<{ badge_valid?: boolean; checks?: Record<string, boolean> }>("check_badge", {
    id: agent.token_address,
  });
  const failed = Object.entries(r.checks ?? {})
    .filter(([, v]) => v === false)
    .map(([k]) => k);
  return {
    name: "badge",
    ok: r.badge_valid === true,
    detail: r.badge_valid
      ? `Verified by Concordium badge valid (${Object.keys(r.checks ?? {}).length} checks, card SHA-256 = on-chain hash)`
      : `badge invalid: ${failed.join(", ") || "no verdict"}`,
    link: `https://agent-registry-mcp.concordium.com/v1/check-badge/${agent.token_address}`,
  };
}

/** EVM address of an uncompressed secp256k1 public key (04 || x || y). */
export function evmAddressOf(publicKeyHex: string): string {
  const raw = publicKeyHex.replace(/^0x/, "").replace(/^04/, "");
  return `0x${keccak256(`0x${raw}`).slice(-40)}`;
}

interface VerifyAi {
  verified: boolean;
  paused?: boolean;
  note?: string;
  provenance?: { parent: { handle: string | null }; model: string | null; genesis_code: string | null; verify_url: string | null };
  certificate?: { found?: boolean; certificate?: { code?: string; status?: string; revokedAt?: string | null; holder?: { wallet?: string } } };
}

/** Call verify_ai on the live bonuz MCP server (public read, no auth). */
export async function bonuzVerifyAi(ai: string): Promise<VerifyAi> {
  const r = await fetch("https://mcp.bonuz.market/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "verify_ai", arguments: { ai } } }),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await r.text();
  const line = text.split("\n").find((l) => l.trim().startsWith("{") || l.startsWith("data: {")) ?? "";
  const msg = JSON.parse(line.replace(/^data: /, ""));
  return JSON.parse(msg.result.content[0].text) as VerifyAi;
}

const BONUZ_EXT = "https://bonuz.market/a2a-extensions/ai-birth-certificate/v1";
const MAX_CARD_BYTES = 64 * 1024;

/**
 * Fetch an Agent Card the way a careful verifier should: https only, no
 * redirects, a timeout and a size cap, and the bytes must hash to the
 * metadata_hash the owner put on chain. Anything else fails closed.
 */
export async function fetchPinnedCard(uri: string, expectedSha256: string | null): Promise<any> {
  const url = new URL(uri);
  if (url.protocol !== "https:") throw new Error("agent_uri is not https");
  if (!expectedSha256) throw new Error("no metadata_hash on chain to check the card against");
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`card fetch HTTP ${res.status}`);
  if (Number(res.headers.get("content-length") ?? 0) > MAX_CARD_BYTES) throw new Error("card too large");
  // Stream with a running cap so a huge or endless body is cut off early.
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = res.body!.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_CARD_BYTES) {
      await reader.cancel();
      throw new Error("card too large");
    }
    chunks.push(value);
  }
  const bytes = Buffer.concat(chunks);
  const hash = createHash("sha256").update(bytes).digest("hex");
  if (hash !== expectedSha256.toLowerCase()) throw new Error("card bytes do not match the on-chain hash");
  return JSON.parse(new TextDecoder().decode(bytes));
}

export async function checkBonuz(agent: AgentRecord): Promise<Check> {
  let card: any;
  try {
    card = agent.agent_uri ? await fetchPinnedCard(agent.agent_uri, agent.metadata_hash_hex) : null;
  } catch (e) {
    return { name: "bonuz", ok: false, detail: `Agent Card not trusted: ${(e as Error).message}` };
  }
  const exts: any[] = Array.isArray(card?.capabilities?.extensions) ? card.capabilities.extensions : [];
  const ext = exts.find((e) => e?.uri === BONUZ_EXT);
  if (!ext || typeof ext.params?.handle !== "string") {
    return { name: "bonuz", ok: false, detail: "the Agent Card names no bonuz birth certificate" };
  }
  const handle: string = ext.params.handle;
  const v = await bonuzVerifyAi(handle);
  if (!v.verified) return { name: "bonuz", ok: false, detail: `bonuz: @${handle} has no valid birth certificate (${v.note ?? "not found"})` };
  if (v.paused) return { name: "bonuz", ok: false, detail: `bonuz: @${handle} is paused by its creator or bonuz` };
  const cert = v.certificate?.certificate;
  if (!cert || cert.status !== "valid" || cert.revokedAt) {
    return { name: "bonuz", ok: false, detail: `bonuz: @${handle}'s birth certificate is ${cert?.revokedAt ? "revoked" : (cert?.status ?? "missing")}` };
  }
  // The certificate's AI wallet must be the EVM key bound to this agent's owner in CIS-8.
  const certWallet = cert.holder?.wallet?.toLowerCase();
  const key = agent.external_reference?.kind === "Cis8" ? agent.external_reference.key : undefined;
  if (!key) return { name: "bonuz", ok: false, detail: "the agent has no CIS-8 external reference to its EVM wallet" };
  const bound = await registry<{ owner?: unknown; status?: unknown } | null>("owner_of_key", {
    external_key: { namespace: key.namespace, key_type: key.key_type, public_key_hex: key.public_key_hex },
  });
  const refAddress = evmAddressOf(key.public_key_hex);
  if (!bound || bound.owner !== agent.owner_account || bound.status !== "Active") {
    return { name: "bonuz", ok: false, detail: `CIS-8 binding of ${refAddress} is not an Active key of the agent's owner` };
  }
  if (certWallet !== refAddress) {
    return { name: "bonuz", ok: false, detail: `the birth certificate is held by ${certWallet}, not the agent's bound wallet ${refAddress}` };
  }
  return {
    name: "bonuz",
    ok: true,
    detail: `bonuz birth certificate ${v.provenance?.genesis_code} valid: @${handle}, parent @${v.provenance?.parent.handle}, model ${v.provenance?.model}; its wallet ${short(refAddress)} is bound to the owner in CIS-8`,
    link: v.provenance?.verify_url ?? undefined,
  };
}

export const short = (s: string) => (s.length > 14 ? `${s.slice(0, 6)}…${s.slice(-4)}` : s);
