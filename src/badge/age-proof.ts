/**
 * "A real, accountable adult stands behind this agent", proven with Concordium
 * Verify & Access V1, without bonuz or the venue learning who that adult is.
 *
 * Three steps, two of them anchored on chain:
 *   1. VERIFIER (the venue's agent) anchors a verification request (VRA): "the
 *      account that owns agent #N belongs to a person aged 18 or more, per an
 *      identity issued by identity provider 0". A `registerData` transaction.
 *   2. PROVER (the agent's human parent) answers with a zero-knowledge
 *      presentation built from their Concordium identity. Nothing is revealed:
 *      not the name, not the birthday, only "dob is at least 18 years ago".
 *      For a minor the proof cannot be built at all.
 *   3. VERIFIER checks the presentation against the chain (credential belongs
 *      to that account, issued by that IdP, not revoked) and anchors a
 *      verification audit record (VAA). A second `registerData` transaction.
 *
 * bonuz stores nothing personal. The public trail is two transaction hashes.
 */

import { randomBytes, randomUUID } from "node:crypto";
import {
  AccountAddress,
  ConcordiumHdWallet,
  CredentialRegistrationId,
  IdentityProviderDID,
  VerifiablePresentationV1,
  VerificationAuditRecordV1,
  VerificationRequestV1,
  buildBasicAccountSigner,
  createAccountCommitmentInputWithHdWallet,
  type IdentityObjectV1,
} from "@concordium/web-sdk";
import { grpcClient } from "../config.js";

export const TEST_IDP = 0;
const NETWORK = "Testnet" as const;

export interface Signer {
  address: string;
  signingKey: string;
}

export interface AnchoredRequest {
  request: VerificationRequestV1.Type;
  /** VRA: the request anchored on chain. */
  requestTx: string;
}

/** Step 1, verifier: anchor "the owner of agent #tokenId is 18+". */
export async function requestAdultProof(
  verifier: Signer,
  agentTokenId: string,
  purpose: string,
): Promise<AnchoredRequest> {
  const grpc = grpcClient();
  const simple = VerificationRequestV1.createSimpleContext(
    randomBytes(32),
    `bonuz-venue-${randomUUID()}`,
    `cis8004:agent:${agentTokenId}`,
    purpose,
  );
  const claims = VerificationRequestV1.claimsBuilder()
    .addAccountClaims([new IdentityProviderDID(NETWORK, TEST_IDP)], (b) => b.addMinimumAge(18))
    .getClaims();
  const request = await VerificationRequestV1.createAndAnchor(
    grpc,
    {
      sender: AccountAddress.fromBase58(verifier.address),
      signer: buildBasicAccountSigner(verifier.signingKey),
    },
    { given: simple.given, requested: simple.requested },
    claims,
    { app: "bonuz", purpose },
  );
  // The prover only accepts a finalized anchor (~2 to 10 s on Concordium).
  await grpc.waitForTransactionFinalization(request.transactionRef);
  return { request, requestTx: request.transactionRef.toString() };
}

export interface Parent {
  seedPhrase: string;
  identityIndex: number;
  /** Which credential (account) of that identity owns the agent. */
  credNumber: number;
  idObject: IdentityObjectV1;
}

/**
 * Step 2, prover: the parent's device builds the zero-knowledge presentation.
 * In production this is the Concordium ID app on the parent's phone (QR or
 * WalletConnect); here the parent's test wallet answers headless.
 * Throws when the statement is false (a minor cannot prove 18+).
 */
export async function proveAdult(
  parent: Parent,
  anchored: AnchoredRequest,
): Promise<VerifiablePresentationV1.Type> {
  const grpc = grpcClient();
  const wallet = ConcordiumHdWallet.fromSeedPhrase(parent.seedPhrase, NETWORK);
  const global = await grpc.getCryptographicParameters();
  const credId = wallet
    .getCredentialId(TEST_IDP, parent.identityIndex, parent.credNumber, global)
    .toString("hex");
  const requested = anchored.request.subjectClaims[0].statements;
  const statements = VerifiablePresentationV1.noRevealRequestedStatements(requested);
  const claims = VerifiablePresentationV1.createAccountClaims(
    NETWORK,
    CredentialRegistrationId.fromHexString(credId),
    TEST_IDP,
    statements,
  );
  const input = createAccountCommitmentInputWithHdWallet(
    requested,
    TEST_IDP,
    parent.idObject.attributeList,
    wallet,
    parent.identityIndex,
    parent.credNumber,
  );
  return VerifiablePresentationV1.createFromAnchor(grpc, anchored.request, [claims], [input], []);
}

export interface AdultCheck {
  ok: boolean;
  /** VRA tx (request anchored). */
  requestTx: string;
  /** VAA tx (verified audit record anchored); only when ok. */
  auditTx?: string;
  /** The account the proven credential belongs to; must equal the agent's owner. */
  provenAccount?: string;
  reason?: string;
}

/** Step 3, verifier: check the presentation on chain and anchor the audit record. */
export async function verifyAdult(
  verifier: Signer,
  anchored: AnchoredRequest,
  presentation: VerifiablePresentationV1.Type,
  expectedOwner: string,
): Promise<AdultCheck> {
  const grpc = grpcClient();
  // Which account does the proven credential sit on? Read it from the chain, never from the prover.
  const vc = presentation.verifiableCredential[0] as unknown as { credentialSubject?: { id?: string } };
  const credHex = (vc.credentialSubject?.id ?? "").split(":").pop() ?? "";
  let provenAccount: string | undefined;
  try {
    const info = await grpc.getAccountInfo(CredentialRegistrationId.fromHexString(credHex));
    provenAccount = AccountAddress.toBase58(info.accountAddress);
  } catch {
    return { ok: false, requestTx: anchored.requestTx, reason: "the proven credential is not on any account" };
  }
  if (provenAccount !== expectedOwner) {
    return {
      ok: false,
      requestTx: anchored.requestTx,
      provenAccount,
      reason: `the proof is for account ${provenAccount}, not the agent's owner ${expectedOwner}`,
    };
  }
  const result = await VerificationAuditRecordV1.createAndAnchor(
    randomUUID(),
    anchored.request,
    presentation,
    grpc,
    {
      metadata: {
        sender: AccountAddress.fromBase58(verifier.address),
        signer: buildBasicAccountSigner(verifier.signingKey),
      },
      info: { app: "bonuz", check: "owner-18-plus" },
    },
    { network: NETWORK },
  );
  if (result.type === "failed") {
    return { ok: false, requestTx: anchored.requestTx, provenAccount, reason: result.error.message };
  }
  await grpc.waitForTransactionFinalization(result.result.anchorTransactionRef);
  return {
    ok: true,
    requestTx: anchored.requestTx,
    auditTx: result.result.anchorTransactionRef.toString(),
    provenAccount,
  };
}
