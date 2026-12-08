/**
 * Rooftop 971 Quest Desk: a venue's booking agent, as an MCP server.
 *
 *   list_slots       free   tonight's 18+ night-quest slots and the house rules
 *   request_entry    free   the venue checks the buyer agent (registry, badge)
 *                           and anchors a Verify & Access request on chain:
 *                           "the human who owns agent #N is 18+"
 *   present_proof    free   the agent hands over its human's zero-knowledge
 *                           presentation; the venue verifies it against the
 *                           chain, anchors the audit record, checks the bonuz
 *                           birth certificate, and issues a 10-minute pass
 *   book_quest_slot  PAID   x402 v2 over MCP (@x402/mcp), 2 testnet CCD in the
 *                           Concordium `exact` scheme, fee sponsored by bonuz's
 *                           facilitator. Refused WITHOUT a payment request when
 *                           the agent has no pass; aborted before settlement
 *                           when the payer is not the agent's registered wallet.
 *
 * Stateless Streamable HTTP; the passes live in memory (a demo venue).
 */

import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { HTTPFacilitatorClient } from "@x402/core/server";
import type { Network, PaymentRequirements } from "@x402/core/types";
import { createPaymentWrapper, x402ResourceServer } from "@x402/mcp";
import { ExactConcordiumScheme } from "@x402/concordium/exact/server";
import { VerifiablePresentationV1 } from "@concordium/web-sdk";
import { z } from "zod";
import { TESTNET, txUrl } from "../config.js";
import type { Keyed } from "../chain.js";
import { requestAdultProof, verifyAdult, type AnchoredRequest } from "../badge/age-proof.js";
import { checkBadge, checkBonuz, checkRegistry, short, type AgentRecord, type Check } from "./checks.js";

export const PRICE_MICRO_CCD = "2000000"; // 2 testnet CCD
const PASS_MS = 10 * 60_000;

const SLOTS = [
  { id: "rooftop-night-quest-2200", name: "Night quest: rooftop treasure hunt", starts: "22:00 Dubai", rule: "18+", price: "2 CCD (testnet)" },
  { id: "rooftop-night-quest-2330", name: "Night quest: skyline photo hunt", starts: "23:30 Dubai", rule: "18+", price: "2 CCD (testnet)" },
];

interface Pending {
  tokenId: string;
  agent: AgentRecord;
  anchored: AnchoredRequest;
  checks: Check[];
}
interface Pass {
  tokenId: string;
  agentWallet: string;
  expires: number;
  checks: Check[];
}

export interface VenueEvent {
  type: string;
  [k: string]: unknown;
}

export interface VenueOptions {
  venue: Keyed; // anchors V&A records, receives payments (payTo)
  facilitatorUrl: string;
  port: number;
  onEvent?: (e: VenueEvent) => void;
  /** Dev only: skip the bonuz birth-certificate check (default: required). */
  skipBonuz?: boolean;
}

const text = (v: unknown, isError = false) => ({
  content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }],
  ...(isError ? { isError: true } : {}),
});

export async function startVenue(opts: VenueOptions): Promise<{ server: Server; url: string }> {
  const emit = (e: VenueEvent) => opts.onEvent?.(e);
  const pending = new Map<string, Pending>();
  const passes = new Map<string, Pass>();
  const bookings: unknown[] = [];

  // x402: the resource server asks bonuz's facilitator what it supports (the
  // sponsor's address arrives as extra.feePayer) and builds the requirements.
  const resourceServer = new x402ResourceServer(new HTTPFacilitatorClient({ url: opts.facilitatorUrl }));
  resourceServer.register(TESTNET.caip2 as Network, new ExactConcordiumScheme());
  await resourceServer.initialize();
  const accepts: PaymentRequirements[] = await resourceServer.buildPaymentRequirements({
    scheme: "exact",
    network: TESTNET.caip2 as Network,
    payTo: opts.venue.address,
    price: { amount: PRICE_MICRO_CCD, asset: "CCD" },
    maxTimeoutSeconds: 300,
  });

  const paid = createPaymentWrapper(resourceServer, {
    accepts,
    resource: { url: "mcp://tool/book_quest_slot", description: "One 18+ night-quest slot at Rooftop 971 (demo)", mimeType: "application/json" },
    hooks: {
      // After the facilitator verified the signed payment, before anything settles.
      onBeforeExecution: async ({ arguments: args, paymentPayload }) => {
        const pass = passes.get(String(args.agent_token_id));
        // Concordium exact payload: a partially signed V1 sponsored transfer.
        const sender = (paymentPayload.payload as { signedTransaction?: { header?: { sender?: string } } })
          .signedTransaction?.header?.sender;
        const ok = !!pass && pass.expires > Date.now() && sender === pass.agentWallet;
        emit({ type: "payer_check", tokenId: args.agent_token_id, sender, expected: pass?.agentWallet, ok });
        return ok;
      },
      onAfterSettlement: async ({ arguments: args, settlement }) => {
        emit({ type: "settled", tokenId: args.agent_token_id, tx: settlement.transaction, link: txUrl(settlement.transaction), payer: settlement.payer });
      },
    },
  } as Parameters<typeof createPaymentWrapper>[1]);

  const bookPaid = paid(async (args: { agent_token_id: string; slot_id: string }) => {
    const slot = SLOTS.find((s) => s.id === args.slot_id) ?? SLOTS[0];
    const booking = { booking: `R971-${randomUUID().slice(0, 8).toUpperCase()}`, slot, agent: `#${args.agent_token_id}`, status: "confirmed" };
    bookings.push(booking);
    return text(booking);
  });

  function buildMcp(): McpServer {
    const mcp = new McpServer({ name: "rooftop-971-quest-desk", version: "0.1.0" });

    mcp.tool("list_slots", "Tonight's 18+ night-quest slots at Rooftop 971 (demo venue on bonuz), price and rules. Free.", {}, async () =>
      text({
        venue: "Rooftop 971 (demo venue, Dubai)",
        slots: SLOTS,
        rules: [
          "Agents only book for adults: the human who owns the agent proves 18+ with Concordium Verify & Access (zero-knowledge; we learn nothing else).",
          "The agent must be Active in the Concordium Agent Registry (CIS-8004) with a valid Verified by Concordium badge.",
          "bonuz AIs: its bonuz birth certificate must be valid and its wallet bound to the same owner (CIS-8).",
          "Pay with x402 from the agent's registered agentWallet. bonuz sponsors the network fee.",
        ],
        flow: ["request_entry", "present_proof", "book_quest_slot (paid)"],
      }),
    );

    mcp.tool(
      "request_entry",
      "Start an entry check for an agent: registry + badge now, then a Verify & Access request (anchored on Concordium) that the agent's human must answer. Free.",
      { agent_token_id: z.string().regex(/^[0-9]+$/).describe("The agent's CIS-8004 token id") },
      async ({ agent_token_id }) => {
        emit({ type: "entry_requested", tokenId: agent_token_id });
        const checks: Check[] = [];
        const reg = await checkRegistry(agent_token_id);
        checks.push(reg.check);
        emit({ type: "check", tokenId: agent_token_id, check: reg.check });
        if (!reg.check.ok || !reg.agent) return text({ admitted: false, checks }, true);
        const badge = await checkBadge(reg.agent);
        checks.push(badge);
        emit({ type: "check", tokenId: agent_token_id, check: badge });
        if (!badge.ok) return text({ admitted: false, checks }, true);
        const anchored = await requestAdultProof(opts.venue, agent_token_id, "Rooftop 971: book an 18+ night quest");
        const requestId = randomUUID();
        pending.set(requestId, { tokenId: agent_token_id, agent: reg.agent, anchored, checks });
        emit({ type: "proof_requested", tokenId: agent_token_id, tx: anchored.requestTx, link: txUrl(anchored.requestTx) });
        return text({
          request_id: requestId,
          checks,
          ask_your_human: `The human who owns agent #${agent_token_id} (account ${short(reg.agent.owner_account)}) must prove they are 18 or older. Nothing else is shared.`,
          verification_request: anchored.request.toJSON(),
          anchored_on_chain: txUrl(anchored.requestTx),
        });
      },
    );

    mcp.tool(
      "present_proof",
      "Hand over the human's zero-knowledge presentation for a request_entry. On success the agent gets a 10-minute pass to book. Free.",
      {
        request_id: z.string().uuid(),
        presentation: z.record(z.string(), z.unknown()).describe("VerifiablePresentationV1 JSON from the human's Concordium ID"),
      },
      async ({ request_id, presentation }) => {
        const p = pending.get(request_id);
        if (!p) return text({ admitted: false, error: "unknown or used request_id" }, true);
        pending.delete(request_id);
        let adult: Check;
        try {
          const vp = VerifiablePresentationV1.fromJSON(presentation as never);
          const r = await verifyAdult(opts.venue, p.anchored, vp, p.agent.owner_account);
          adult = r.ok
            ? { name: "adult", ok: true, detail: `owner's Concordium identity proves 18+ (zero-knowledge, nothing revealed); audit record anchored`, link: txUrl(r.auditTx!) }
            : { name: "adult", ok: false, detail: `18+ proof rejected: ${r.reason}`, link: txUrl(p.anchored.requestTx) };
        } catch (e) {
          adult = { name: "adult", ok: false, detail: `18+ proof rejected: ${(e as Error).message}`, link: txUrl(p.anchored.requestTx) };
        }
        const checks = [...p.checks, adult];
        emit({ type: "check", tokenId: p.tokenId, check: adult });
        if (!adult.ok) return text({ admitted: false, checks }, true);
        const bonuz = opts.skipBonuz
          ? { name: "bonuz" as const, ok: true, detail: "SKIPPED (dev run with --skip-bonuz)" }
          : await checkBonuz(p.agent);
        checks.push(bonuz);
        emit({ type: "check", tokenId: p.tokenId, check: bonuz });
        if (!bonuz.ok) return text({ admitted: false, checks }, true);
        passes.set(p.tokenId, { tokenId: p.tokenId, agentWallet: p.agent.agent_wallet!, expires: Date.now() + PASS_MS, checks });
        emit({ type: "admitted", tokenId: p.tokenId });
        return text({ admitted: true, pass_valid_minutes: PASS_MS / 60_000, pay_from: p.agent.agent_wallet, checks });
      },
    );

    mcp.tool(
      "book_quest_slot",
      "Book one 18+ night-quest slot. PAID with x402: 2 testnet CCD in the Concordium exact scheme, fee sponsored by bonuz. Needs a pass from present_proof; pay from the agent's registered agentWallet.",
      {
        agent_token_id: z.string().regex(/^[0-9]+$/),
        slot_id: z.string(),
      },
      async (args, extra) => {
        const pass = passes.get(args.agent_token_id);
        if (!pass || pass.expires < Date.now()) {
          emit({ type: "refused_no_pass", tokenId: args.agent_token_id });
          return text({ booked: false, error: "No entry pass: run request_entry and present_proof first. No payment was requested." }, true);
        }
        return bookPaid(args, extra as never);
      },
    );
    return mcp;
  }

  const MAX_BODY = 256 * 1024;
  const server = createServer(async (req, res) => {
    if (req.url !== "/mcp") {
      res.writeHead(404).end();
      return;
    }
    try {
      let body: unknown;
      if (req.method === "POST") {
        let raw = "";
        for await (const chunk of req) {
          raw += chunk;
          if (raw.length > MAX_BODY) {
            res.writeHead(413).end();
            return;
          }
        }
        try {
          body = raw ? JSON.parse(raw) : undefined;
        } catch {
          res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "invalid JSON" }));
          return;
        }
      }
      const mcp = buildMcp();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on("close", () => {
        transport.close();
        mcp.close();
      });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (e) {
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: (e as Error).message }));
    }
  });
  await new Promise<void>((resolve) => server.listen(opts.port, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${opts.port}/mcp` };
}
