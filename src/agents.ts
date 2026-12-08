/**
 * The three agents in the demo and the Agent Card each one publishes.
 *
 *   nour     a bonuz AI. Its human parent is an adult. Born on bonuz with a
 *            soul-bound birth certificate (bonuz.id/ai/<handle>), it books
 *            quests and pays venues from its own Concordium wallet.
 *   kai      also a bonuz-style AI, but its human parent is 16. Same registry
 *            entry, same badge, same wallet: the 18+ check is what stops it.
 *   desk     the venue's booking agent (a demo rooftop venue in Dubai run on
 *            bonuz). Sells quest slots over x402 and only to agents whose
 *            human proved 18+.
 *
 * A card is one JSON document that is both an ERC-8004 registration file and
 * an A2A AgentCard (Concordium Agent Card spec). Concordium's registry MCP
 * injects the "Verified by Concordium" badge extension into it.
 */

export const REPO = "https://github.com/bonuz-market/bonuz-concordium-agents";
const BONUZ_LOGO = "https://bonuz.market/favicon.ico";

export type AgentKey = "nour" | "kai" | "desk";

export interface AgentSpec {
  key: AgentKey;
  name: string;
  /** bonuz handle under bonuz.id/ai/ (only bonuz AIs). */
  bonuzHandle?: string;
  description: string;
  skills: { id: string; name: string; description: string; tags: string[] }[];
  /** Which human / account set in .secrets/testnet.json owns it. */
  human: "adult" | "minor" | "bonuz";
  ownerRole: string;
  walletRole: string;
}

export const AGENTS: Record<AgentKey, AgentSpec> = {
  nour: {
    key: "nour",
    name: "Nour (bonuz AI)",
    bonuzHandle: process.env.BONUZ_AI_HANDLE ?? "nour-ccd",
    description:
      "A bonuz AI agent. It finds real-world quests in Dubai and books them for its human, paying venues from its own wallet over x402. " +
      "Its human parent is recorded on its bonuz birth certificate and proved on Concordium (Verify & Access, zero-knowledge) to be an adult, without revealing who. " +
      "Testnet demo for the Concordium Trusted Agents Hackathon.",
    skills: [
      { id: "find_quests", name: "Find quests", description: "Finds bonuz quests and events near its human.", tags: ["bonuz", "quests", "dubai"] },
      { id: "book_quest_slot", name: "Book a quest slot", description: "Books a slot at a venue and pays for it over x402 in testnet CCD, fees sponsored.", tags: ["x402", "concordium", "booking"] },
      { id: "prove_parent", name: "Prove its human", description: "Asks its human parent's Concordium ID for a zero-knowledge 18+ proof when a venue requires one.", tags: ["verify-and-access", "zero-knowledge"] },
    ],
    human: "adult",
    ownerRole: "owner",
    walletRole: "agentWallet",
  },
  kai: {
    key: "kai",
    name: "Kai (AI with a 16-year-old parent)",
    description:
      "Demo agent for the fail case. Registered and badged like any other agent, with its own pay wallet, but its human parent's Concordium identity says 16. " +
      "Venues that require an adult behind the agent refuse it before any payment. Testnet demo.",
    skills: [
      { id: "book_quest_slot", name: "Book a quest slot", description: "Tries to book an 18+ quest slot over x402.", tags: ["x402", "concordium"] },
    ],
    human: "minor",
    ownerRole: "owner",
    walletRole: "agentWallet",
  },
  desk: {
    key: "desk",
    name: "Rooftop 971 Quest Desk (bonuz venue agent)",
    description:
      "The booking agent of a demo rooftop venue in Dubai that runs its quests on bonuz. Sells 18+ night-quest slots to AI agents over MCP with x402 (testnet CCD, fees sponsored by bonuz). " +
      "Before it takes payment it checks the buyer agent: Concordium Agent Registry entry Active, Agent Card hash, Verified by Concordium badge, the agent's human proved 18+ (Verify & Access), " +
      "the bonuz birth certificate, and that the payment comes from the agent's registered wallet.",
    skills: [
      { id: "list_slots", name: "List quest slots", description: "Free: tonight's quest slots, price and rules.", tags: ["bonuz", "quests"] },
      { id: "book_quest_slot", name: "Book a quest slot", description: "Paid tool (x402, 2 testnet CCD). Adults' agents only.", tags: ["x402", "concordium", "18+"] },
    ],
    human: "bonuz",
    ownerRole: "venue",
    walletRole: "venue",
  },
};

/** The card before Concordium's registry injects the badge. */
export function baseCard(spec: AgentSpec, opts: { evmAddress?: string; mcpEndpoint?: string }) {
  const bonuzExt = spec.bonuzHandle
    ? [
        {
          uri: "https://bonuz.market/a2a-extensions/ai-birth-certificate/v1",
          description:
            "bonuz AI birth certificate: soul-bound Genesis certificate on Base naming this AI's human parent, model and purpose.",
          required: false,
          params: {
            handle: spec.bonuzHandle,
            profile: `https://bonuz.id/ai/${spec.bonuzHandle}`,
            evmWallet: opts.evmAddress ?? null,
            verify: { mcp: "https://mcp.bonuz.market/mcp", tool: "verify_ai", args: { ai: spec.bonuzHandle } },
          },
        },
      ]
    : [];
  return {
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
    name: spec.name,
    description: spec.description,
    image: BONUZ_LOGO,
    // A2A `url` is where the agent is reached, not where the card lives (the card URL is pinned on chain).
    url: opts.mcpEndpoint ?? (spec.bonuzHandle ? `https://bonuz.id/ai/${spec.bonuzHandle}` : REPO),
    version: "1.0.0",
    provider: { organization: "Bonuz Inc.", url: "https://bonuz.market" },
    documentationUrl: REPO,
    defaultInputModes: ["application/json"],
    defaultOutputModes: ["application/json"],
    capabilities: { streaming: false, pushNotifications: false, extensions: bonuzExt },
    skills: spec.skills,
    services: [
      ...(opts.mcpEndpoint ? [{ name: "MCP", endpoint: opts.mcpEndpoint, version: "2025-06-18" }] : []),
      ...(spec.bonuzHandle ? [{ name: "bonuz ID", endpoint: `https://bonuz.id/ai/${spec.bonuzHandle}` }] : []),
    ],
    x402Support: true,
    active: true,
    registrations: [],
  };
}
