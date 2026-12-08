/**
 * Concordium testnet constants. Every value was read from a live source on
 * 8 Dec 2026: the Agent Registry MCP `contract_info` tool, `@x402/concordium`
 * constants, and the testnet wallet-proxy.
 */
import { ConcordiumGRPCNodeClient, credentials } from "@concordium/web-sdk/nodejs";

export const TESTNET = {
  caip2: "ccd:4221332d34e1694168c2a0c0b3fd0f27",
  genesisHashPrefix: "4221332d34e1694168c2a0c0b3fd0f27",
  grpc: { host: "grpc.testnet.concordium.com", port: 20000 },
  walletProxy: "https://wallet-proxy.testnet.concordium.com",
  explorer: "https://ccdexplorer.io/testnet",
  /** CIS-8004 Agent Registry (agent NFTs + ERC-8004 card anchor). */
  agentRegistry: { index: 12802n, subindex: 0n },
  /** CIS-8 External Key Registry (binds an EVM key to a Concordium account). */
  cis8Registry: { index: 12801n, subindex: 0n },
  /** Concordium's hosted Agent Registry MCP (holds no keys, builds sign-ready payloads). */
  registryMcp: "https://agent-registry-mcp.concordium.com/mcp",
  registryRest: "https://agent-registry-mcp.concordium.com",
} as const;

export const txUrl = (hash: string) => `${TESTNET.explorer}/transaction/${hash}`;
export const accountUrl = (address: string) => `${TESTNET.explorer}/account/${address}`;

let client: ConcordiumGRPCNodeClient | undefined;
export function grpcClient(): ConcordiumGRPCNodeClient {
  client ??= new ConcordiumGRPCNodeClient(TESTNET.grpc.host, TESTNET.grpc.port, credentials.createSsl(), {
    timeout: 30_000,
  });
  return client;
}
