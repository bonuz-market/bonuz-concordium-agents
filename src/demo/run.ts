/**
 * The demo, as one function: start bonuz's facilitator and the venue, then run
 * the buyers one after another. Every step comes out as a DemoEvent tagged with
 * its case, so a terminal (scripts/demo.mts) and a web page (scripts/demo-ui.mts)
 * show the same run.
 */
import { readFileSync } from "node:fs";
import { TransactionHash } from "@concordium/web-sdk";
import { startFacilitator } from "../x402/facilitator.js";
import { startVenue } from "../venue/server.js";
import { runBuyer, type BuyerStep } from "../agent/buyer.js";
import { accountUrl, grpcClient, txUrl } from "../config.js";
import { closeRegistry } from "../registry/registry-mcp.js";

export interface DemoEvent {
  at: string;
  caseId?: string;
  type: string;
  [k: string]: unknown;
}

export interface DemoCase {
  id: string;
  label: string;
  human: string;
  tokenId: string;
  wallet: { address: string; signingKey: string };
  parent: { seedPhrase: string; identityIndex: number; credNumber: number; idObject: unknown };
}

export function loadCases(): { cases: DemoCase[]; sponsor: { address: string; signingKey: string }; venue: { address: string; signingKey: string } } {
  const T = JSON.parse(readFileSync(".secrets/testnet.json", "utf8"));
  const R = JSON.parse(readFileSync(".secrets/registry.json", "utf8"));
  const parent = (h: any) => ({ seedPhrase: h.seedPhrase, identityIndex: 0, credNumber: 0, idObject: h.identity });
  return {
    sponsor: T.bonuz.accounts.sponsor,
    venue: T.bonuz.accounts.venue,
    cases: [
      { id: "nour", label: "Nour, a bonuz AI", human: "adult (born 1990)", tokenId: R.nour.tokenId, wallet: T.adult.accounts.agentWallet, parent: parent(T.adult) },
      { id: "kai", label: "Kai", human: "16 years old (born 2011)", tokenId: R.kai.tokenId, wallet: T.minor.accounts.agentWallet, parent: parent(T.minor) },
      { id: "nour-wrong-wallet", label: "Nour, wrong wallet", human: "adult (born 1990)", tokenId: R.nour.tokenId, wallet: T.adult.accounts.owner, parent: parent(T.adult) },
    ],
  };
}

/** What the chain says about a finalized transfer: who paid the price, who paid the fee. */
export async function transferDetail(hash: string) {
  const fin = await grpcClient().waitForTransactionFinalization(TransactionHash.fromHexString(hash));
  // Round-trip through JSON so SDK amount types become plain strings.
  const sum: any = JSON.parse(JSON.stringify(fin.summary, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
  return {
    hash,
    link: txUrl(hash),
    status: "finalized",
    sender: sum.sender,
    senderFee: String(sum.cost ?? ""),
    sponsor: sum.sponsor?.sponsor,
    sponsorFee: String(sum.sponsor?.cost ?? ""),
    amount: String(sum.transfer?.amount ?? ""),
    to: sum.transfer?.to,
  };
}

export async function runDemo(opts: {
  only?: string;
  skipBonuz?: boolean;
  pauseMs?: number;
  onEvent: (e: DemoEvent) => void;
}): Promise<{ results: Record<string, BuyerStep[]>; events: DemoEvent[]; sponsor: string; venue: string }> {
  const { cases, sponsor, venue: venueAcct } = loadCases();
  const events: DemoEvent[] = [];
  let caseId: string | undefined;
  const emit = (e: Omit<DemoEvent, "at">) => {
    const ev = { at: new Date().toISOString(), caseId, ...e } as DemoEvent;
    events.push(ev);
    opts.onEvent(ev);
  };
  const fac = await startFacilitator(sponsor, 4022, { onSettled: (e) => emit({ type: "facilitator_settled", ...e }) });
  const venue = await startVenue({
    venue: venueAcct,
    facilitatorUrl: "http://127.0.0.1:4022",
    port: 4021,
    skipBonuz: opts.skipBonuz,
    onEvent: (e) => emit({ ...e, source: "venue" }),
  });
  emit({ type: "ready", sponsor: sponsor.address, venue: venueAcct.address, sponsorLink: accountUrl(sponsor.address), venueLink: accountUrl(venueAcct.address) });

  const results: Record<string, BuyerStep[]> = {};
  const pause = () => new Promise((r) => setTimeout(r, opts.pauseMs ?? 0));
  try {
    for (const c of cases.filter((c) => !opts.only || c.id === opts.only)) {
      caseId = c.id;
      emit({ type: "case_start", label: c.label, human: c.human, tokenId: c.tokenId, wallet: c.wallet.address });
      await pause();
      results[c.id] = await runBuyer({
        name: c.id,
        tokenId: c.tokenId,
        wallet: c.wallet,
        parent: c.parent as any,
        venueUrl: venue.url,
        onStep: (s) => emit({ type: "buyer_step", step: s.step, ok: s.ok, data: s.data, source: "agent" }),
      });
      const last = results[c.id].at(-1)!;
      const booked = last.step === "book_quest_slot" && last.ok;
      if (booked) {
        const settled = events.find((e) => e.caseId === c.id && e.type === "settled");
        if (settled) emit({ type: "tx_detail", ...(await transferDetail(String(settled.tx))) });
      }
      emit({ type: "case_end", booked });
      await pause();
    }
  } finally {
    caseId = undefined;
    venue.server.close();
    fac.close();
    await closeRegistry();
  }
  return { results, events, sponsor: accountUrl(sponsor.address), venue: accountUrl(venueAcct.address) };
}
