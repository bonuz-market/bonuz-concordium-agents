/** Print a testnet transaction's outcome: sender, sponsor, cost, events. Usage: npx tsx scripts/show-tx.mts <hash> */
import { TransactionHash } from "@concordium/web-sdk";
import { grpcClient, txUrl } from "../src/config.js";

const hash = process.argv[2];
if (!hash) throw new Error("usage: show-tx <hash>");
const status = await grpcClient().getBlockItemStatus(TransactionHash.fromHexString(hash));
console.log(txUrl(hash));
console.log(JSON.stringify(status, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1));
