/**
 * Client for Concordium's hosted Agent Registry MCP server
 * (agent-registry-mcp.concordium.com/mcp). It reads the CIS-8004 / CIS-8
 * registries and builds sign-ready payloads; it never holds a key. We sign
 * and send ourselves (src/chain.ts).
 *
 * Speaking MCP to it with the official SDK client is the point: bonuz agents
 * already talk MCP, so the registry is one more MCP server to them.
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { TESTNET } from "../config.js";

let client: Client | undefined;

async function mcp(): Promise<Client> {
  if (client) return client;
  const c = new Client({ name: "bonuz-concordium-agents", version: "0.1.0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(TESTNET.registryMcp)));
  client = c;
  return c;
}

/** Call a registry tool on testnet and return its JSON result. */
export async function registry<T = any>(tool: string, args: Record<string, unknown> = {}): Promise<T> {
  const c = await mcp();
  const res = (await c.callTool({ name: tool, arguments: { network: "testnet", ...args } })) as {
    content?: { type: string; text?: string }[];
    isError?: boolean;
  };
  const text = res.content?.find((x) => x.type === "text")?.text ?? "";
  if (res.isError) throw new Error(`registry ${tool}: ${text.slice(0, 400)}`);
  try {
    return JSON.parse(text) as T;
  } catch {
    return text as T;
  }
}

/** A sign-ready payload as the registry's build_* tools return it. */
export interface BuiltPayload {
  contract_address: { index: number; subindex: number };
  receive_name: string;
  parameter_hex: string;
  suggested_energy: number;
}

export async function closeRegistry() {
  await client?.close();
  client = undefined;
}
