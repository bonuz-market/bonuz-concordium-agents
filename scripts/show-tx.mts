/** Print a finalized testnet transfer: who paid the price, who paid the fee. Usage: npx tsx scripts/show-tx.mts <hash> */
import { transferDetail } from "../src/demo/run.js";
console.log(await transferDetail(process.argv[2] ?? ""));
process.exit(0);
