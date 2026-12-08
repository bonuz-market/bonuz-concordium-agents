import { readFileSync } from "node:fs";
import { requestAdultProof, proveAdult, verifyAdult } from "../src/badge/age-proof.js";
import { txUrl } from "../src/config.js";
const s = JSON.parse(readFileSync(".secrets/testnet.json", "utf8"));
const verifier = s.bonuz.accounts.venue;
for (const who of ["adult", "minor"]) {
  const h = s[who];
  const anchored = await requestAdultProof(verifier, "test", "bonuz: book an 18+ night quest");
  console.log(who, "VRA", txUrl(anchored.requestTx));
  try {
    const p = await proveAdult({ seedPhrase: h.seedPhrase, identityIndex: 0, credNumber: 0, idObject: h.identity }, anchored);
    const r = await verifyAdult(verifier, anchored, p, h.accounts.owner.address);
    console.log(who, JSON.stringify(r), r.auditTx ? txUrl(r.auditTx) : "");
  } catch (e) { console.log(who, "PROOF FAILED:", (e as Error).message.slice(0, 300)); }
}
process.exit(0);
