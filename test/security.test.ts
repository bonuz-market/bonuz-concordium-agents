/**
 * The checks a venue relies on, with the network mocked: what must pass, and
 * every way a buyer could try to slip through.
 */
import { createHash, randomBytes } from "node:crypto";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { secp256k1 } from "@noble/curves/secp256k1";
import { privateKeyToAccount } from "viem/accounts";

const registryMock = vi.fn();
vi.mock("../src/registry/registry-mcp.js", () => ({ registry: (...a: unknown[]) => registryMock(...a), closeRegistry: async () => {} }));

const { checkBonuz, fetchPinnedCard } = await import("../src/venue/checks.js");
const { startUi } = await import("../src/demo/ui-server.js");
const { startFacilitator } = await import("../src/x402/facilitator.js");

const BONUZ_EXT = "https://bonuz.market/a2a-extensions/ai-birth-certificate/v1";
const OWNER = "3RyeDuTfhG4pzh8Zuj4sR6dZpzStLrDaRM5yBs5odrNQymwA9k";
const priv = `0x${randomBytes(32).toString("hex")}` as const;
const pub = Buffer.from(secp256k1.getPublicKey(priv.slice(2), false)).toString("hex");
const wallet = privateKeyToAccount(priv).address.toLowerCase();

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const cardFor = (uri = BONUZ_EXT) => `${JSON.stringify({ name: "Nour", capabilities: { extensions: [{ uri, params: { handle: "nour-ccd" } }] } })}\n`;
const agentFor = (card: string, over: Record<string, unknown> = {}) => ({
  token_id: "1988",
  token_address: "JyP9XaxKHf7uqwfrnCaWf",
  owner_account: OWNER,
  agent_uri: "https://cards.example/nour.json",
  metadata_hash_hex: sha(card),
  agent_wallet: "4HWKPcnQVhe1borJ1M6ZZaCb4dsr9ZSjV46L3HSQF7QNTCtoB3",
  status: "Active" as const,
  external_reference: { kind: "Cis8", key: { namespace: "eip155:8453", key_type: "secp256k1-uncompressed", public_key_hex: pub } },
  ...over,
});
const verifyAi = (over: Record<string, unknown> = {}, cert: Record<string, unknown> = {}) => ({
  verified: true,
  paused: false,
  provenance: { parent: { handle: "mende" }, model: "Claude", genesis_code: "ABC123", verify_url: "https://app.bonuz.market/verify/ABC123" },
  certificate: { found: true, certificate: { code: "ABC123", status: "valid", revokedAt: null, holder: { wallet }, ...cert } },
  ...over,
});

/** fetch stub: the card URL serves `card`, mcp.bonuz.market answers verify_ai with `ai`. */
function stubFetch(card: string, ai: unknown) {
  const f = vi.fn(async (url: URL | string, init?: RequestInit) => {
    if (String(url).startsWith("https://mcp.bonuz.market")) {
      return new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(ai) }] } })}\n\n`);
    }
    expect(init?.redirect).toBe("error");
    return new Response(card);
  });
  vi.stubGlobal("fetch", f);
  return f;
}

beforeEach(() => {
  registryMock.mockReset();
  registryMock.mockResolvedValue({ owner: OWNER, status: "Active" });
});
afterEach(() => vi.unstubAllGlobals());

describe("fetchPinnedCard", () => {
  it("returns the card when its bytes hash to the on-chain value", async () => {
    const card = cardFor();
    stubFetch(card, null);
    await expect(fetchPinnedCard("https://cards.example/c.json", sha(card))).resolves.toMatchObject({ name: "Nour" });
  });
  it("refuses a card whose bytes changed", async () => {
    stubFetch(cardFor(), null);
    await expect(fetchPinnedCard("https://cards.example/c.json", sha("other"))).rejects.toThrow(/do not match/);
  });
  it("refuses http and a missing on-chain hash", async () => {
    await expect(fetchPinnedCard("http://cards.example/c.json", "00")).rejects.toThrow(/https/);
    await expect(fetchPinnedCard("https://cards.example/c.json", null)).rejects.toThrow(/no metadata_hash/);
  });
  it("cuts off a huge body, with or without Content-Length", async () => {
    const big = "x".repeat(70 * 1024);
    vi.stubGlobal("fetch", async () => new Response(big, { headers: { "content-length": String(big.length) } }));
    await expect(fetchPinnedCard("https://cards.example/c.json", sha(big))).rejects.toThrow(/too large/);
    const stream = new ReadableStream({
      pull(c) {
        c.enqueue(new TextEncoder().encode("y".repeat(16 * 1024)));
      },
    });
    vi.stubGlobal("fetch", async () => new Response(stream));
    await expect(fetchPinnedCard("https://cards.example/c.json", "00")).rejects.toThrow(/too large/);
  });
});

describe("checkBonuz", () => {
  it("passes a real bonuz AI whose certificate wallet is the owner's CIS-8 key", async () => {
    const card = cardFor();
    stubFetch(card, verifyAi());
    const c = await checkBonuz(agentFor(card));
    expect(c).toMatchObject({ name: "bonuz", ok: true });
    expect(registryMock).toHaveBeenCalledWith("owner_of_key", expect.objectContaining({ external_key: expect.objectContaining({ public_key_hex: pub }) }));
  });
  it("ignores a look-alike extension URI", async () => {
    const card = cardFor("https://evil.example/bonuz.market/a2a-extensions/ai-birth-certificate/v1");
    stubFetch(card, verifyAi());
    expect((await checkBonuz(agentFor(card))).detail).toMatch(/names no bonuz birth certificate/);
  });
  it("fails when the card on the server is not the pinned one", async () => {
    const card = cardFor();
    stubFetch(card, verifyAi());
    expect(await checkBonuz(agentFor(card, { metadata_hash_hex: sha("old card") }))).toMatchObject({ ok: false, detail: expect.stringMatching(/not trusted/) });
  });
  it.each([
    ["no certificate", { verified: false, note: "not found" }, {}, /no valid birth certificate/],
    ["paused AI", { paused: true }, {}, /paused/],
    ["revoked certificate", {}, { revokedAt: "2026-12-01T00:00:00Z" }, /revoked/],
    ["certificate not valid", {}, { status: "pending" }, /pending/],
    ["certificate held by another wallet", {}, { holder: { wallet: "0x000000000000000000000000000000000000dead" } }, /held by/],
  ])("fails on %s", async (_n, ai, cert, msg) => {
    const card = cardFor();
    stubFetch(card, verifyAi(ai, cert));
    expect(await checkBonuz(agentFor(card))).toMatchObject({ ok: false, detail: expect.stringMatching(msg) });
  });
  it.each([
    ["another owner", { owner: "494UxkoKAGAdcgQtHR4zKshfSnnRvNf7uG3NS4VANLvXC7k2zq", status: "Active" }],
    ["an owner that only contains the account", { owner: `${OWNER}x`, status: "Active" }],
    ["a revoked key", { owner: OWNER, status: "Revoked" }],
    ["an unknown key", null],
  ])("fails when the CIS-8 key belongs to %s", async (_n, bound) => {
    registryMock.mockResolvedValue(bound);
    const card = cardFor();
    stubFetch(card, verifyAi());
    expect(await checkBonuz(agentFor(card))).toMatchObject({ ok: false, detail: expect.stringMatching(/CIS-8 binding/) });
  });
  it("fails without a CIS-8 external reference", async () => {
    const card = cardFor();
    stubFetch(card, verifyAi());
    expect((await checkBonuz(agentFor(card, { external_reference: null }))).ok).toBe(false);
  });
});

function call(port: number, path: string, method: string, headers: Record<string, string>, body?: string) {
  return new Promise<number>((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    r.on("error", reject);
    r.end(body);
  });
}

describe("local servers", () => {
  it("demo UI answers only its own Host and Origin", async () => {
    const ui = await startUi({ port: 0 });
    const port = (ui.address() as AddressInfo).port;
    const self = `127.0.0.1:${port}`;
    try {
      expect(await call(port, "/", "GET", { host: self })).toBe(200);
      expect(await call(port, "/", "GET", { host: "evil.example" })).toBe(403);
      expect(await call(port, "/start", "POST", { host: self, origin: "https://evil.example" })).toBe(403);
      expect(await call(port, "/../.secrets/testnet.json", "GET", { host: self })).not.toBe(200);
    } finally {
      ui.close();
    }
  });
  it("facilitator rejects bad JSON, missing fields and huge bodies", async () => {
    const fac = await startFacilitator({ address: "3tQfNUA5BJeUSaX8DwbPLfWT81faXBsycyPRoxng3eTbrZ6iy1", signingKey: randomBytes(32).toString("hex") }, 0);
    const port = (fac.address() as AddressInfo).port;
    const h = { host: `127.0.0.1:${port}`, "content-type": "application/json" };
    try {
      expect(await call(port, "/verify", "POST", h, "{nope")).toBe(400);
      expect(await call(port, "/verify", "POST", h, "{}")).toBe(400);
      expect(await call(port, "/settle", "POST", h, "null")).toBe(400);
      expect(await call(port, "/verify", "POST", h, JSON.stringify({ pad: "x".repeat(100 * 1024) }))).toBe(413);
      expect(await call(port, "/nope", "GET", h)).toBe(404);
    } finally {
      fac.close();
    }
  });
});
