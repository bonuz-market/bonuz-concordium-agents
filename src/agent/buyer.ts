/**
 * A bonuz AI acting as a buyer: an MCP client that pays with x402.
 *
 * It talks to the venue's MCP server, asks its human for the 18+ proof when
 * the venue requires one, and pays from its OWN Concordium wallet (the
 * agentWallet registered in CIS-8004). The payment is an x402 v2 `exact`
 * payment on Concordium: a CCD transfer the agent signs as sender, naming
 * the facilitator as sponsor. The agent needs CCD for the price, not for gas.
 */

import { AccountAddress, VerificationRequestV1, buildBasicAccountSigner } from "@concordium/web-sdk";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Network } from "@x402/core/types";
import { ExactConcordiumScheme } from "@x402/concordium/exact/client";
import { createx402MCPClient } from "@x402/mcp";
import { TESTNET } from "../config.js";
import type { Keyed } from "../chain.js";
import { proveAdult, type Parent } from "../badge/age-proof.js";

export interface BuyerStep {
  step: string;
  ok: boolean;
  data?: unknown;
}

const parse = (r: { content?: unknown }) => {
  const t = (r.content as { type: string; text?: string }[] | undefined)?.find((c) => c.type === "text")?.text ?? "{}";
  try {
    return JSON.parse(t);
  } catch {
    return { text: t };
  }
};

export async function runBuyer(opts: {
  name: string;
  tokenId: string;
  wallet: Keyed; // the agent's own pay wallet
  parent: Parent; // stands in for the human's Concordium ID app
  venueUrl: string;
  onStep?: (s: BuyerStep) => void;
}): Promise<BuyerStep[]> {
  const steps: BuyerStep[] = [];
  const log = (s: BuyerStep) => {
    steps.push(s);
    opts.onStep?.(s);
  };

  const client = createx402MCPClient({
    name: opts.name,
    version: "0.1.0",
    schemes: [
      {
        network: TESTNET.caip2 as Network,
        client: new ExactConcordiumScheme(
          { accountAddress: AccountAddress.fromBase58(opts.wallet.address), signer: buildBasicAccountSigner(opts.wallet.signingKey) },
          { grpcUrl: `${TESTNET.grpc.host}:${TESTNET.grpc.port}`, useTls: true },
        ),
      },
    ],
    // The agent's own spend limit, enforced by the x402 client before it signs:
    // only testnet CCD, at most 5 CCD per payment.
    spendControls: {
      allowedAssets: [{ network: TESTNET.caip2 as Network, asset: "CCD", maxAmountPerPayment: "5000000" }],
    },
    autoPayment: true,
    // The agent's own spending rule: pay at most 5 CCD per call, only in CCD on testnet.
    onPaymentRequested: ({ paymentRequired }) => {
      const a = paymentRequired.accepts[0];
      const ok = a.network === TESTNET.caip2 && a.asset === "CCD" && BigInt(a.amount) <= 5_000_000n;
      log({ step: "payment_requested", ok, data: { amount: a.amount, asset: a.asset, payTo: a.payTo, sponsor: (a.extra as any)?.feePayer } });
      return ok;
    },
  });
  await client.connect(new StreamableHTTPClientTransport(new URL(opts.venueUrl)));
  try {
    const slots = parse(await client.callTool("list_slots", {}));
    log({ step: "list_slots", ok: true, data: slots.slots?.[0] });

    const entry = await client.callTool("request_entry", { agent_token_id: opts.tokenId });
    const e = parse(entry);
    log({ step: "request_entry", ok: !entry.isError, data: e });
    if (entry.isError) return steps;

    // The human's device answers. In production: the Concordium ID app, one tap.
    let presentation: unknown;
    try {
      const request = VerificationRequestV1.fromJSON(e.verification_request);
      const vp = await proveAdult(opts.parent, { request, requestTx: request.transactionRef.toString() });
      presentation = vp.toJSON();
      log({ step: "human_proved", ok: true });
    } catch (err) {
      log({ step: "human_proved", ok: false, data: (err as Error).message });
      return steps;
    }

    const proof = await client.callTool("present_proof", { request_id: e.request_id, presentation });
    const p = parse(proof);
    log({ step: "present_proof", ok: !proof.isError && p.admitted === true, data: p });
    if (proof.isError) return steps;

    const booked = await client.callTool("book_quest_slot", { agent_token_id: opts.tokenId, slot_id: slots.slots[0].id });
    log({
      step: "book_quest_slot",
      ok: !booked.isError && booked.paymentMade === true,
      data: { result: parse(booked), paymentMade: booked.paymentMade, payment: booked.paymentResponse },
    });
    return steps;
  } finally {
    await client.close();
  }
}
