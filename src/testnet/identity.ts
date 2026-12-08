/**
 * Concordium testnet identities and accounts, made headless.
 *
 * On Concordium every account is opened from an identity that an identity
 * provider (IdP) issued to a real person. That is what makes "a verified human
 * stands behind this account" a protocol fact rather than a claim. On testnet
 * the "Test IDP (Personal)" skips the document check and issues an identity
 * from the attributes you type into its form, so a demo can create its own
 * fictional humans: one adult, one minor.
 *
 * Steps (Concordium wallet-SDK guide, "Create an identity" and "Credential
 * deployment"):
 *   1. derive the identity secrets from a BIP-39 seed (ConcordiumHdWallet),
 *   2. send the identity request to the IdP's issuanceStart URL,
 *   3. submit the IdP's test form (fictional attributes, date of birth included),
 *   4. poll the `code_uri` the IdP redirects to until the identity object is ready,
 *   5. deploy one credential per account (credNumber 0, 1, ...): each one opens a
 *      new account tied to that identity. No fee is charged for this.
 *
 * Testnet only. The seed lives in .secrets/ (git-ignored, mode 0600).
 */

import {
  AccountAddress,
  ConcordiumHdWallet,
  TransactionExpiry,
  createCredentialPayload,
  createIdentityRequestWithKeys,
  getAccountAddress,
  serializeCredentialDeploymentPayload,
  signCredentialTransaction,
  type IdentityObjectV1,
} from "@concordium/web-sdk";
import { grpcClient, TESTNET } from "../config.js";

export interface TestAttributes {
  firstName: string;
  lastName: string;
  /** YYYYMMDD */
  dob: string;
  /** ISO 3166-1 alpha-2 */
  countryOfResidence: string;
  nationality: string;
}

interface IpWithMetadata {
  ipInfo: { ipIdentity: number; [k: string]: unknown };
  arsInfos: Record<string, unknown>;
  metadata: { issuanceStart: string };
}

const TEST_IDP_INDEX = 0; // "Test IDP (Personal)"

export async function testIdp(): Promise<IpWithMetadata> {
  const ips = (await (await fetch(`${TESTNET.walletProxy}/v1/ip_info`)).json()) as IpWithMetadata[];
  const ip = ips.find((x) => x.ipInfo.ipIdentity === TEST_IDP_INDEX);
  if (!ip) throw new Error("Test IDP not found on testnet wallet-proxy");
  return ip;
}

/** Ask the Test IDP for an identity and fill its test form. Returns the identity object. */
export async function issueTestIdentity(
  seedPhrase: string,
  identityIndex: number,
  attrs: TestAttributes,
): Promise<IdentityObjectV1> {
  const ip = await testIdp();
  const client = grpcClient();
  const globalContext = await client.getCryptographicParameters();
  const w = ConcordiumHdWallet.fromSeedPhrase(seedPhrase, "Testnet");
  const ipIndex = ip.ipInfo.ipIdentity;
  const request = createIdentityRequestWithKeys({
    arsInfos: ip.arsInfos as never,
    arThreshold: Math.min(Object.keys(ip.arsInfos).length - 1, 255),
    ipInfo: ip.ipInfo as never,
    globalContext,
    idCredSec: w.getIdCredSec(ipIndex, identityIndex).toString("hex"),
    prfKey: w.getPrfKey(ipIndex, identityIndex).toString("hex"),
    blindingRandomness: w.getSignatureBlindingRandomness(ipIndex, identityIndex).toString("hex"),
  });

  const redirectUri = "http://localhost/identity-callback";
  const start = new URL(ip.metadata.issuanceStart);
  start.searchParams.set("scope", "identity");
  start.searchParams.set("response_type", "code");
  start.searchParams.set("redirect_uri", redirectUri);
  start.searchParams.set("state", JSON.stringify({ idObjectRequest: request }));
  const first = await fetch(start, { redirect: "manual" });
  const formUrl = first.headers.get("location");
  if (first.status !== 302 || !formUrl) throw new Error(`IdP did not redirect (HTTP ${first.status})`);

  // The test form carries three hidden fields bound to this request.
  const html = await (await fetch(formUrl)).text();
  const hidden = (name: string) => {
    const m = html.match(new RegExp(`name="${name}"\\s+value="([^"]*)"`));
    if (!m) throw new Error(`test form has no ${name}`);
    return m[1];
  };
  const expiry = new Date();
  expiry.setFullYear(expiry.getFullYear() + 5);
  const body = new URLSearchParams({
    id_cred_pub: hidden("id_cred_pub"),
    endpoint_version: hidden("endpoint_version"),
    id_cred_pub_signature: hidden("id_cred_pub_signature"),
    firstName: attrs.firstName,
    lastName: attrs.lastName,
    sex: "",
    dob: attrs.dob,
    countryOfResidence: attrs.countryOfResidence,
    nationality: attrs.nationality,
    idDocType: "0",
    idDocNo: "",
    idDocIssuer: "",
    idDocIssuedAt: "",
    idDocExpiresAt: "",
    nationalIdNo: "",
    taxIdNo: "",
    expiry: `${expiry.getFullYear()}-${String(expiry.getMonth() + 1).padStart(2, "0")}`,
  });
  const submit = await fetch(new URL("/api/submit", formUrl), {
    method: "POST",
    body,
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
  });
  let done = submit.headers.get("location") ?? "";
  // The verifier may bounce through the IdP before landing on redirect_uri#code_uri=...
  for (let hop = 0; hop < 5 && done && !done.includes("code_uri=") && !done.startsWith(redirectUri); hop++) {
    const next = await fetch(new URL(done, formUrl), { redirect: "manual" });
    done = next.headers.get("location") ?? "";
  }
  if (process.env.DEBUG_IDP) console.log("IdP final redirect:", done.slice(0, 200));
  const codeUri = decodeURIComponent(done.split("#code_uri=")[1] ?? "");
  if (!codeUri) {
    throw new Error(`IdP submit gave no code_uri (HTTP ${submit.status}): ${(await submit.text()).slice(0, 300)}`);
  }

  for (let i = 0; i < 60; i++) {
    const r = (await (await fetch(codeUri)).json()) as {
      status: "pending" | "done" | "error";
      detail?: string;
      token?: { identityObject: { value: IdentityObjectV1 } };
    };
    if (r.status === "done" && r.token) return r.token.identityObject.value;
    if (r.status === "error") throw new Error(`IdP refused the identity: ${r.detail}`);
    await new Promise((res) => setTimeout(res, 2000));
  }
  throw new Error("identity still pending after 2 minutes");
}

export interface OpenedAccount {
  address: string;
  /** Ed25519 signing key of credential 0, key 0 (hex). */
  signingKey: string;
  identityIndex: number;
  credNumber: number;
  /** Credential deployment tx hash (opens the account). */
  openedTx: string;
}

/** Open a new account from an identity (credential deployment, no fee). */
export async function openAccount(
  seedPhrase: string,
  identityIndex: number,
  credNumber: number,
  idObject: IdentityObjectV1,
): Promise<OpenedAccount> {
  const ip = await testIdp();
  const client = grpcClient();
  const globalContext = await client.getCryptographicParameters();
  const seedAsHex = ConcordiumHdWallet.fromSeedPhrase(seedPhrase, "Testnet");
  const expiry = TransactionExpiry.fromDate(new Date(Date.now() + 5 * 60_000));
  const payload = createCredentialPayload(
    {
      ipInfo: ip.ipInfo as never,
      arsInfos: ip.arsInfos as never,
      globalContext,
      idObject,
      revealedAttributes: [],
      credNumber,
      seedAsHex: seedHexOf(seedPhrase),
      net: "Testnet",
      identityIndex,
    },
    expiry,
  );
  const signingKey = seedAsHex
    .getAccountSigningKey(ip.ipInfo.ipIdentity, identityIndex, credNumber)
    .toString("hex");
  const signature = await signCredentialTransaction(payload as never, signingKey);
  const raw = serializeCredentialDeploymentPayload([signature], payload);
  const tx = await client.sendCredentialDeploymentTransaction(raw, expiry);
  const address = getAccountAddress(payload.unsignedCdi.credId);
  return {
    address: AccountAddress.toBase58(address),
    signingKey,
    identityIndex,
    credNumber,
    openedTx: Buffer.from(tx.buffer).toString("hex"),
  };
}

function seedHexOf(seedPhrase: string): string {
  // ConcordiumHdWallet keeps the BIP-39 seed as hex (private field); createCredentialPayload wants it.
  const w = ConcordiumHdWallet.fromSeedPhrase(seedPhrase, "Testnet") as unknown as { seedAsHex: string };
  return w.seedAsHex;
}

/** One testnet CCD drop (20,000 CCD) per account, only before its first incoming transfer. */
export async function requestTestCcd(address: string): Promise<string | null> {
  const r = await fetch(`${TESTNET.walletProxy}/v0/testnetGTUDrop/${address}`, { method: "PUT" });
  if (!r.ok) throw new Error(`faucet HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = (await r.json()) as { submissionId?: string };
  return j.submissionId ?? null;
}
