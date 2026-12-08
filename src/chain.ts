/**
 * Sending transactions to Concordium testnet with the web-sdk v12
 * `Transaction` API, optionally SPONSORED: the sender signs, a second account
 * (bonuz's fee sponsor) co-signs and pays the fee. This is the protocol-level
 * sponsored transaction (account transaction V1, protocol 10) that x402 on
 * Concordium uses too. A parent registering their AI never needs CCD.
 */

import {
  AccountAddress,
  CcdAmount,
  ContractAddress,
  Energy,
  Parameter,
  ReceiveName,
  Transaction,
  TransactionExpiry,
  buildBasicAccountSigner,
  type BlockItemSummaryInBlock,
} from "@concordium/web-sdk";
import { grpcClient } from "./config.js";

/** What Transaction.updateContract / transfer / registerData return (the SDK does not export the name). */
export type InitialTx = ReturnType<typeof Transaction.updateContract>;

export interface Keyed {
  address: string;
  signingKey: string;
}

export interface Sent {
  txHash: string;
  summary: BlockItemSummaryInBlock;
}

/** Sign (and sponsor), send, wait for finalization; throw if the chain rejected it. */
export async function sendTx(
  tx: InitialTx | ReturnType<typeof Transaction.transfer> | ReturnType<typeof Transaction.registerData>,
  sender: Keyed,
  sponsor?: Keyed,
): Promise<Sent> {
  const grpc = grpcClient();
  const senderAddr = AccountAddress.fromBase58(sender.address);
  const { nonce } = await grpc.getNextAccountNonce(senderAddr);
  const configured = (tx as InitialTx).addMetadata({
    sender: senderAddr,
    nonce,
    expiry: TransactionExpiry.futureMinutes(5),
  });
  let signable: Transaction.Signable;
  if (sponsor) {
    const built = configured.addSponsor(AccountAddress.fromBase58(sponsor.address)).build();
    const senderSigned = await Transaction.sign(built, buildBasicAccountSigner(sender.signingKey));
    signable = await Transaction.sponsor(
      senderSigned as Parameters<typeof Transaction.sponsor>[0],
      buildBasicAccountSigner(sponsor.signingKey),
    );
  } else {
    signable = await Transaction.sign(configured.build(), buildBasicAccountSigner(sender.signingKey));
  }
  const hash = await grpc.sendTransaction(Transaction.finalize(signable));
  const summary = await grpc.waitForTransactionFinalization(hash);
  const txHash = hash.toString();
  const s = summary.summary as { type?: string; transactionType?: string; rejectReason?: unknown };
  if (s.transactionType === "failed" || s.rejectReason) {
    throw new Error(`transaction ${txHash} rejected: ${JSON.stringify(s.rejectReason ?? s, bigintJson)}`);
  }
  return { txHash, summary };
}

/** A contract update from a sign-ready payload (as Concordium's registry MCP returns them). */
export function contractUpdate(p: {
  contract: { index: number | bigint; subindex: number | bigint };
  receiveName: string;
  parameterHex: string;
  energy: number;
}): InitialTx {
  return Transaction.updateContract(
    {
      amount: CcdAmount.zero(),
      address: ContractAddress.create(BigInt(p.contract.index), BigInt(p.contract.subindex)),
      receiveName: ReceiveName.fromString(p.receiveName),
      message: Parameter.fromHexString(p.parameterHex),
    },
    Energy.create(p.energy),
  );
}

export function bigintJson(_k: string, v: unknown) {
  return typeof v === "bigint" ? v.toString() : v;
}
