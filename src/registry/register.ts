/**
 * Put a bonuz AI in Concordium's Agent Registry (CIS-8004) and link it to
 * everything it already is:
 *
 *   register            mint the agent NFT to the human parent's account
 *   setAgentURI         pin the ERC-8004 / A2A Agent Card (URL + SHA-256)
 *   setAgentWallet      the AI's own Concordium account that pays (x402),
 *                       consented to by that wallet's key (ed25519)
 *   registerExternalKey (CIS-8) bind the AI's existing EVM wallet, the one
 *                       holding its bonuz birth certificate on Base, to the
 *                       parent's Concordium account, proven by an EVM
 *                       personal_sign from that key
 *   setExternalReference point the agent at that CIS-8 binding
 *   setMetadata         bonuz.id = bonuz.id/ai/<handle>
 *
 * Every transaction is sent by the parent and SPONSORED by bonuz: the parent
 * needs no CCD to register an AI. Payloads come from Concordium's hosted
 * registry MCP (build_*); only we hold keys.
 */

import { createHash } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519.js";
import { privateKeyToAccount } from "viem/accounts";
import { contractUpdate, sendTx, type Keyed } from "../chain.js";
import { registry, type BuiltPayload } from "./registry-mcp.js";

export const sha256Hex = (bytes: string | Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

async function send(built: BuiltPayload, sender: Keyed, sponsor: Keyed) {
  return sendTx(
    contractUpdate({
      contract: built.contract_address,
      receiveName: built.receive_name,
      parameterHex: built.parameter_hex,
      energy: built.suggested_energy,
    }),
    sender,
    sponsor,
  );
}

/** CIS-2 Mint event (tag 254): token id = u8 length + bytes, read as u64 LE. */
function mintedTokenId(summary: unknown): string {
  const json = JSON.stringify(summary, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  for (const m of json.matchAll(/"(fe[0-9a-f]+)"/g)) {
    const hex = m[1];
    const len = parseInt(hex.slice(2, 4), 16);
    if (len !== 8) continue;
    const id = Buffer.from(hex.slice(4, 4 + 16), "hex").readBigUInt64LE(0);
    return id.toString();
  }
  throw new Error("no CIS-2 mint event in the register transaction");
}

export interface RegisteredAgent {
  tokenId: string;
  tokenAddress?: string;
  txs: Record<string, string>;
}

/** Step 1: mint the agent NFT to the owner. */
export async function registerAgent(owner: Keyed, sponsor: Keyed) {
  const built = await registry<BuiltPayload>("build_register", { sender: owner.address });
  const sent = await send(built, owner, sponsor);
  return { tokenId: mintedTokenId(sent.summary), tx: sent.txHash };
}

/** Step 2: the card with the Concordium badge injected (needs the token id). */
export async function badgeCard(baseCard: object, ownerAddress: string, tokenId: string, agentWallet: string) {
  const out = await registry<{ agent_card_json?: string; card_json?: string; token_address?: string }>(
    "build_agent_badge",
    {
      card_json: JSON.stringify(baseCard),
      owner_account: ownerAddress,
      token_id: tokenId,
      agent_wallet: agentWallet,
    },
  );
  const json = out.agent_card_json ?? out.card_json;
  if (!json) throw new Error(`build_agent_badge returned no card: ${JSON.stringify(out).slice(0, 300)}`);
  // Pretty-print once, so the hosted bytes are stable and readable.
  return { bytes: `${JSON.stringify(JSON.parse(json), null, 2)}\n`, tokenAddress: out.token_address };
}

/** Step 3: pin the hosted card (URL + SHA-256 of the served bytes). */
export async function pinCard(owner: Keyed, sponsor: Keyed, tokenId: string, agentUri: string, hashHex: string) {
  const built = await registry<BuiltPayload>("build_set_agent_uri", {
    token_id: tokenId,
    agent_uri: agentUri,
    metadata_hash_hex: hashHex,
    sender: owner.address,
  });
  return (await send(built, owner, sponsor)).txHash;
}

/** Step 4: the AI's own pay wallet, consented to by that wallet's key. */
export async function setAgentWallet(owner: Keyed, sponsor: Keyed, tokenId: string, wallet: Keyed) {
  const deadline = Date.now() + 10 * 60_000;
  const canon = await registry<{ canonical_bytes_hex?: string; bytes_hex?: string }>(
    "set_agent_wallet_canonical_bytes",
    { token_id: tokenId, new_wallet: wallet.address, deadline_unix_ms: deadline },
  );
  const hex = canon.canonical_bytes_hex ?? canon.bytes_hex;
  if (!hex) throw new Error(`no canonical bytes: ${JSON.stringify(canon).slice(0, 300)}`);
  const sig = ed25519.sign(Buffer.from(hex, "hex"), Buffer.from(wallet.signingKey, "hex"));
  const built = await registry<BuiltPayload>("build_set_agent_wallet", {
    token_id: tokenId,
    new_wallet: wallet.address,
    deadline_unix_ms: deadline,
    signature_hex: Buffer.from(sig).toString("hex"),
    sender: owner.address,
  });
  return (await send(built, owner, sponsor)).txHash;
}

/** Step 5: CIS-8 binding of the AI's existing EVM key + the agent's external reference. */
export async function linkEvmWallet(
  owner: Keyed,
  sponsor: Keyed,
  tokenId: string,
  evmPrivateKey: `0x${string}`,
  evmNamespace = "eip155:8453",
) {
  const evm = privateKeyToAccount(evmPrivateKey);
  const publicKeyHex = evm.publicKey.slice(2); // 65 bytes, 04 || x || y
  const canon = await registry<{ canonical_bytes_hex?: string; bytes_hex?: string }>("build_cis8_canonical_bytes", {
    concordium_account: owner.address,
    external_namespace: evmNamespace,
    external_key_namespace: evmNamespace,
    external_key_type: "secp256k1-uncompressed",
    external_public_key_hex: publicKeyHex,
    proof_scheme: "ethereum-personal-sign",
  });
  const hex = canon.canonical_bytes_hex ?? canon.bytes_hex;
  if (!hex) throw new Error(`no CIS-8 canonical bytes: ${JSON.stringify(canon).slice(0, 300)}`);
  const signature = await evm.signMessage({ message: { raw: `0x${hex}` } });
  const built = await registry<BuiltPayload & { identifier?: unknown }>("build_cis8_register", {
    external_key: { namespace: evmNamespace, key_type: "secp256k1-uncompressed", public_key_hex: publicKeyHex },
    proof: { scheme: "ethereum-personal-sign", signature_hex: signature.slice(2) },
    metadata: [
      { key: "evm.address", value: evm.address.toLowerCase() },
      { key: "role", value: "bonuz AI wallet (holds its birth certificate)" },
    ],
    sender: owner.address,
  });
  const bindTx = (await send(built, owner, sponsor)).txHash;
  const refBuilt = await registry<BuiltPayload>("build_set_external_reference", {
    token_id: tokenId,
    external_reference: {
      contract_address: { index: 12801, subindex: 0 },
      kind: "Cis8",
      key: { namespace: evmNamespace, key_type: "secp256k1-uncompressed", public_key_hex: publicKeyHex },
    },
    sender: owner.address,
  });
  const refTx = (await send(refBuilt, owner, sponsor)).txHash;
  return { bindTx, refTx, evmAddress: evm.address.toLowerCase() };
}

/** Step 6: one on-chain metadata key (UTF-8 value). */
export async function setMetadata(owner: Keyed, sponsor: Keyed, tokenId: string, key: string, value: string) {
  const built = await registry<BuiltPayload>("build_set_metadata", {
    token_id: tokenId,
    key,
    value_hex: Buffer.from(value, "utf8").toString("hex"),
    sender: owner.address,
  });
  return (await send(built, owner, sponsor)).txHash;
}
