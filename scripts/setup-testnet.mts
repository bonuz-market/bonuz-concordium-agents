/**
 * One-time setup: three fictional testnet humans, their accounts, test CCD.
 *   adult  (born 1990)  -> owner of the bonuz AI "Nour" + Nour's own pay account
 *   minor  (born 2011)  -> owner of a second AI + its pay account (the fail case)
 *   bonuz  (born 1985)  -> the venue's payTo account + the x402 fee sponsor
 * Writes .secrets/testnet.json (keys, git-ignored) and public/accounts.json (addresses + tx links).
 * Re-runnable: skips what already exists.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { generateMnemonic, english } from "viem/accounts";
import { issueTestIdentity, openAccount, requestTestCcd, type TestAttributes } from "../src/testnet/identity.js";
import { accountUrl, txUrl } from "../src/config.js";

const FILE = ".secrets/testnet.json";
type Human = { seedPhrase: string; attrs: TestAttributes; identity?: unknown; accounts: Record<string, any> };
const state: Record<string, Human> = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {};
const save = () => writeFileSync(FILE, JSON.stringify(state, null, 2), { mode: 0o600 });

const plan: Record<string, { attrs: TestAttributes; accounts: string[] }> = {
  adult: { attrs: { firstName: "Test", lastName: "Parent", dob: "19900314", countryOfResidence: "AE", nationality: "DE" }, accounts: ["owner", "agentWallet"] },
  minor: { attrs: { firstName: "Test", lastName: "Teen", dob: "20110602", countryOfResidence: "AE", nationality: "AE" }, accounts: ["owner", "agentWallet"] },
  bonuz: { attrs: { firstName: "Test", lastName: "Venue", dob: "19850101", countryOfResidence: "AE", nationality: "AE" }, accounts: ["venue", "sponsor"] },
};

for (const [name, p] of Object.entries(plan)) {
  state[name] ??= { seedPhrase: generateMnemonic(english, 256), attrs: p.attrs, accounts: {} };
  save();
  const h = state[name];
  if (!h.identity) {
    console.log(`[${name}] issuing test identity (dob ${p.attrs.dob})...`);
    h.identity = await issueTestIdentity(h.seedPhrase, 0, p.attrs);
    save();
  }
  for (const [i, role] of p.accounts.entries()) {
    if (h.accounts[role]) continue;
    console.log(`[${name}] opening account ${role} (credential ${i})...`);
    h.accounts[role] = await openAccount(h.seedPhrase, 0, i, h.identity as never);
    save();
    console.log(`  ${h.accounts[role].address}  ${txUrl(h.accounts[role].openedTx)}`);
  }
}

// Accounts appear once their credential deployment is finalized (~10 s). Then one faucet drop each.
await new Promise((r) => setTimeout(r, 20_000));
for (const [name, h] of Object.entries(state)) {
  for (const [role, a] of Object.entries(h.accounts)) {
    if (a.faucet) continue;
    try {
      a.faucet = await requestTestCcd(a.address);
      save();
      console.log(`[${name}/${role}] faucet ${a.faucet}`);
    } catch (e) {
      console.log(`[${name}/${role}] faucet failed: ${(e as Error).message}`);
    }
  }
}

mkdirSync("public", { recursive: true });
const pub = Object.fromEntries(
  Object.entries(state).map(([n, h]) => [
    n,
    {
      dob: h.attrs.dob,
      accounts: Object.fromEntries(
        Object.entries(h.accounts).map(([r, a]) => [r, { address: a.address, explorer: accountUrl(a.address), opened: txUrl(a.openedTx) }]),
      ),
    },
  ]),
);
writeFileSync("public/accounts.json", JSON.stringify(pub, null, 2));
console.log("done");
