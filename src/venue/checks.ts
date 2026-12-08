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
  certificate?: { certificate?: { holder?: { wallet?: string } } };
}

/** Call verify_ai on the live bonuz MCP server (public read, no auth). */
export async function bonuzVerifyAi(ai: string): Promise<VerifyAi> {
  const r = await fetch("https://mcp.bonuz.market/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "verify_ai", arguments: { ai } } }),
  });
  const text = await r.text();
  const line = text.split("\n").find((l) => l.trim().startsWith("{") || l.startsWith("data: {")) ?? "";
  const msg = JSON.parse(line.replace(/^data: /, ""));
  return JSON.parse(msg.result.content[0].text) as VerifyAi;
}

export async function checkBonuz(agent: AgentRecord): Promise<Check> {
  const card = agent.agent_uri ? ((await (await fetch(agent.agent_uri)).json()) as any) : null;
  const ext = card?.capabilities?.extensions?.find((e: any) =>
    String(e.uri).includes("bonuz.market/a2a-extensions/ai-birth-certificate"),
  );
  if (!ext) return { name: "bonuz", ok: false, detail: "the Agent Card names no bonuz birth certificate" };
  const handle = String(ext.params.handle);
  const v = await bonuzVerifyAi(handle);
  if (!v.verified) return { name: "bonuz", ok: false, detail: `bonuz: @${handle} has no valid birth certificate (${v.note ?? "not found"})` };
  if (v.paused) return { name: "bonuz", ok: false, detail: `bonuz: @${handle} is paused by its creator or bonuz` };
  // The certificate's AI wallet must be the EVM key bound to this agent's owner in CIS-8.
  const certWallet = v.certificate?.certificate?.holder?.wallet?.toLowerCase();
  const key = agent.external_reference?.key;
  if (!key) return { name: "bonuz", ok: false, detail: "the agent has no CIS-8 external reference to its EVM wallet" };
  const bound = await registry<{ owner?: string; account?: string; status?: string } | null>("owner_of_key", {
    external_key: { namespace: key.namespace, key_type: key.key_type, public_key_hex: key.public_key_hex },
  });
  const boundOwner = bound ? (bound.owner ?? bound.account ?? JSON.stringify(bound)) : null;
  const refAddress = evmAddressOf(key.public_key_hex);
  if (!boundOwner || !String(boundOwner).includes(agent.owner_account)) {
    return { name: "bonuz", ok: false, detail: `CIS-8 binding of ${refAddress} does not point to the agent's owner` };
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
