/**
 * bonuz's x402 facilitator for Concordium: the party that SPONSORS the fee.
 *
 * There is no hosted x402 facilitator for Concordium yet, and that is fine:
 * the official `@x402/concordium` facilitator scheme runs anywhere. An AI
 * agent signs a CCD transfer naming bonuz as sponsor; this service checks it
 * against the venue's requirements (9 rules: amount, payTo, sender signature
 * against the chain, expiry, sponsor = us ...), adds the sponsor signature,
 * submits it and waits for finalization. The agent's wallet pays the price,
 * bonuz pays the gas. Nobody here can move the agent's money on their own.
 *
 * Wire format: the standard x402 v2 facilitator HTTP API, so any
 * `HTTPFacilitatorClient` (our MCP server's included) can use it:
 *   GET  /supported
 *   POST /verify   { x402Version, paymentPayload, paymentRequirements }
 *   POST /settle   { x402Version, paymentPayload, paymentRequirements }
 */

import { createServer, type Server } from "node:http";
import { x402Facilitator } from "@x402/core/facilitator";
import type { Network } from "@x402/core/types";
import { toConcordiumFacilitatorSigner } from "@x402/concordium";
import { ExactConcordiumScheme } from "@x402/concordium/exact/facilitator";
import { TESTNET } from "../config.js";
import type { Keyed } from "../chain.js";

export function buildFacilitator(sponsor: Keyed) {
  const signer = toConcordiumFacilitatorSigner(sponsor.address, sponsor.signingKey, {
    host: TESTNET.grpc.host,
    port: TESTNET.grpc.port,
    useTls: true,
    network: TESTNET.caip2 as Network,
  });
  return new x402Facilitator().register(
    TESTNET.caip2 as Network,
    new ExactConcordiumScheme({ signer, requireFinalization: true }),
  );
}

export interface FacilitatorEvents {
  onSettled?: (info: { txHash: string; payer?: string; amount: string }) => void;
}

const MAX_BODY = 64 * 1024;

const json = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

/** Serve the facilitator on localhost. */
export function startFacilitator(sponsor: Keyed, port: number, events: FacilitatorEvents = {}): Promise<Server> {
  const facilitator = buildFacilitator(sponsor);
  const server = createServer(async (req, res) => {
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(json(body));
    };
    try {
      if (req.method === "GET" && req.url === "/supported") return send(200, facilitator.getSupported());
      if (req.method === "POST" && (req.url === "/verify" || req.url === "/settle")) {
        let raw = "";
        for await (const chunk of req) {
          raw += chunk;
          if (raw.length > MAX_BODY) return send(413, { error: "body too large" });
        }
        let body: { paymentPayload?: any; paymentRequirements?: any } | null;
        try {
          body = JSON.parse(raw);
        } catch {
          return send(400, { error: "invalid JSON" });
        }
        const { paymentPayload, paymentRequirements } = body ?? {};
        if (!paymentPayload || !paymentRequirements) return send(400, { error: "paymentPayload and paymentRequirements are required" });
        if (req.url === "/verify") return send(200, await facilitator.verify(paymentPayload, paymentRequirements));
        const settled = await facilitator.settle(paymentPayload, paymentRequirements);
        if (settled.success) {
          events.onSettled?.({ txHash: settled.transaction, payer: settled.payer, amount: paymentRequirements.amount });
        }
        return send(200, settled);
      }
      send(404, { error: "not found" });
    } catch (e) {
      send(500, { error: (e as Error).message });
    }
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}
