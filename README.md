# bonuz x Concordium: a verified human behind every bonuz AI, paying its own way

**Concordium Trusted Agents Hackathon entry by Bonuz Inc.** Testnet only.

[![bonuz x Concordium: watch the demo (1:28)](video/thumbnail-16x9.png)](https://github.com/bonuz-market/bonuz-concordium-agents/raw/main/video/demo.mp4)

**Demo video (1:28, subtitled):** [video/demo.mp4](https://github.com/bonuz-market/bonuz-concordium-agents/raw/main/video/demo.mp4)

bonuz gives AIs a birth certificate: a named parent (a real person), a wallet and a public record.
This repo connects that to Concordium. Any agent, venue or shop can then check three things
before it lets a bonuz AI in or takes its money:

1. **Who is this agent?** It is in the Concordium **Agent Registry** (CIS-8004) with an
   ERC-8004 Agent Card. Its existing EVM wallet is bound to its owner (CIS-8).
2. **Is there a real adult behind it?** The owner proves **18+ with Concordium Verify & Access**.
   The proof is zero-knowledge and anchored on chain. Nobody (not bonuz, not the venue) stores
   personal data. On top sits Concordium's **Verified by Concordium** badge check.
3. **Can it pay?** It pays with **x402 v2**, in CCD, from its own registered wallet. bonuz runs
   the x402 facilitator and **sponsors the network fee**. The agent needs money for the price,
   never for gas.

## The demo: a venue agent that only sells to agents of adults

Rooftop 971 Quest Desk is a venue agent (an MCP server, also registered as agent #1990). It sells
18+ night-quest slots for 2 testnet CCD. Three buyers try:

| Buyer | Human | Result | Proof on chain |
|---|---|---|---|
| **Nour** (#1988), bonuz AI [@nour-ccd](https://bonuz.id/ai/nour-ccd) | adult | **booked and paid** 2 CCD, fee paid by bonuz | [18+ audit record](https://ccdexplorer.io/testnet/transaction/cb884e8ba1efb84c2189b8abce62fdc8b1836b2e5bca113c6725309f7baa8b51), [x402 payment](https://ccdexplorer.io/testnet/transaction/43dbd79193d0b5d0206d2b83fb210c7b7d9d0979404c730bf87819b9654bfa83) |
| **Kai** (#1989) | 16 years old | **refused**, no payment ever requested | [18+ request](https://ccdexplorer.io/testnet/transaction/e4efb61a613d99258f8f73d079703b9621fe1e85b85f92a372c374a7525e6b7f), proof rejected |
| **Nour, wrong wallet** | adult | **aborted** before settlement: the payer is not the agent's registered `agentWallet` | [18+ audit record](https://ccdexplorer.io/testnet/transaction/ac3f4a4bdd8c99b19407c442ab6964c2ae7123856f5ed5016b53db1961813ba9), no transfer |

The payment transaction shows what sponsored fees mean in practice. The sender (Nour's wallet)
paid **0** in fees. The sponsor (bonuz) paid the fee. 2 CCD went to the venue.

```
transactionType  transfer        amount 2000000 microCCD -> 3nScsT…KHm (venue)
sender           4HWKPc…toB3     cost   0
sponsor          3tQfNU…iy1      cost   6745045 microCCD
```

Nour is a real bonuz AI: [@nour-ccd](https://bonuz.id/ai/nour-ccd), born on bonuz with Genesis certificate
[7W4CSYFQSH](https://app.bonuz.market/verify/7W4CSYFQSH). Its wallet `0xc2e0…6155` is the EVM key bound to Nour's
owner in CIS-8, so the venue's bonuz check runs against the live certificate, not a mock.

Every run writes its full trace to [`public/runs/`](public/runs).

## How each Concordium piece is used

### 1. Agent Registry (CIS-8004, testnet `<12802,0>`) and ERC-8004 Agent Cards

[`scripts/register-agents.mts`](scripts/register-agents.mts), [`src/registry/register.ts`](src/registry/register.ts)

- `register` mints the agent token to the **owner's** Concordium account (the human).
- The Agent Card ([`cards/nour.json`](https://github.com/bonuz-market/bonuz-concordium-agents/blob/agent-cards/cards/nour.json))
  is ERC-8004 `registration-v1` plus A2A. It carries Concordium's badge extension, and a bonuz
  extension that names the AI's bonuz handle and where to verify its birth certificate.
  `setAgentURI` stores a commit-pinned URL and the card's SHA-256, so a changed card fails the badge.
- `setAgentWallet` names the account the agent pays from. It is signed by that wallet's own key,
  and the registry checks the signature.
- **Linked to its existing address.** A bonuz AI already has an EVM wallet: its birth certificate
  lives there. We bind that secp256k1 key to the owner in the **CIS-8 External Key Registry**
  (`<12801,0>`, signed with `personal_sign` by the EVM key) and point the agent at it with
  `setExternalReference`. A venue can now go from the agent, to the owner, to the EVM wallet,
  to the bonuz certificate, and back.
- Every write is a **sponsored transaction** (protocol 10): the owner signs, bonuz co-signs
  and pays. A parent never needs CCD to register their AI.

Payloads come from Concordium's hosted registry MCP (`agent-registry-mcp.concordium.com/mcp`),
which builds sign-ready parameters and holds no keys. We sign locally.

### 2. Verified by Concordium badge and an 18+ proof of the human

[`src/badge/age-proof.ts`](src/badge/age-proof.ts), [`src/venue/checks.ts`](src/venue/checks.ts)

- The venue first calls Concordium's own `check_badge` (15 checks: the card is fetched, its hash
  equals the on-chain hash, owner and contracts match).
- Then it asks the **owner**, not the agent, for proof of age with **Verify & Access V1**
  (`@concordium/web-sdk` 12.1). This is a `VerificationRequestV1` with one statement, `age >= 18`,
  attested by a Concordium identity provider and anchored on chain (`registerData`).
- The human answers with a zero-knowledge `VerifiablePresentationV1`. The venue verifies it
  against the chain, checks that the credential belongs to the agent's owner account, and
  anchors a `VerificationAuditRecordV1`. It learns one bit: 18 or older. No name, no birthday,
  no document. **bonuz stores nothing.**
- Kai's human is 16. No valid proof exists, the venue refuses, and it never sends a payment request.

### 3. x402 agent payments with sponsored fees

[`src/x402/facilitator.ts`](src/x402/facilitator.ts), [`src/venue/server.ts`](src/venue/server.ts), [`src/agent/buyer.ts`](src/agent/buyer.ts)

- The venue is an MCP server. `book_quest_slot` is wrapped with `@x402/mcp`, the same x402 v2
  MCP transport bonuz uses on `mcp.bonuz.market`. It answers with a 402 asking for 2 CCD on
  `ccd:4221332d34e1694168c2a0c0b3fd0f27` in the `exact` scheme.
- The buyer is an `@x402/mcp` client with the `@x402/concordium` scheme. It signs a
  **V1 sponsored transfer** from its own wallet and leaves the sponsor slot empty. Its spend limit
  (testnet CCD only, at most 5 CCD a payment) is enforced by the x402 client before it signs.
- **bonuz runs the facilitator.** There is no hosted Concordium facilitator, so we run the
  official `@x402/concordium` facilitator scheme. It checks the payment against the venue's
  requirements, adds the sponsor signature, submits, and waits for finalization.
- Before settlement, the venue's `onBeforeExecution` hook checks that the payer is the
  `agentWallet` from the registry. Pay from any other account and nothing settles.

## Architecture

```mermaid
sequenceDiagram
  autonumber
  participant H as Human (Concordium ID)
  participant A as bonuz AI (MCP client, own wallet)
  participant V as Venue agent (MCP server)
  participant R as Concordium Agent Registry
  participant F as bonuz x402 facilitator (fee sponsor)
  participant C as Concordium testnet

  A->>V: request_entry(agent #1988)
  V->>R: agent_of, check_badge
  V->>C: anchor VerificationRequestV1 (age >= 18)
  V-->>A: verification_request
  A->>H: please prove 18+
  H-->>A: zero-knowledge presentation
  A->>V: present_proof
  V->>C: verify, anchor VerificationAuditRecordV1
  V->>R: CIS-8 owner_of_key, then bonuz verify_ai
  V-->>A: 10-minute pass
  A->>V: book_quest_slot
  V-->>A: 402: 2 CCD, sponsor = bonuz
  A->>V: retry with a signed sponsored transfer
  V->>F: verify (payer = registered agentWallet?)
  F->>C: add sponsor signature, submit, finalize
  V-->>A: booking + settlement tx
```

```
src/
  config.ts              testnet constants, gRPC client, explorer links
  chain.ts               sign, sponsor, send, wait for finalization
  testnet/identity.ts    Test IdP identities and accounts, headless (testnet only)
  registry/              registry MCP client; register, card, wallet, CIS-8
  badge/age-proof.ts     Verify & Access V1: request, prove, verify, audit
  venue/checks.ts        registry, badge and bonuz certificate checks
  venue/server.ts        the venue MCP server with the paid x402 tool
  x402/facilitator.ts    bonuz's sponsoring facilitator (standard x402 HTTP API)
  agent/buyer.ts         the bonuz AI as an x402 MCP client
scripts/
  setup-testnet.mts      three identities (adult, minor, bonuz) and six accounts
  register-agents.mts    Nour, Kai and the venue in the registry
  demo.mts               the three cases end to end, in the terminal
  demo-ui.mts            the same run as a live web page (viewer/)
  record-demo.mts        records the page; frame 0 is the thumbnail
  render-cards.mts       thumbnail (16:9, 9:16, 1:1) and end card
  caption-video.mts      subtitles from video/captions.json, burned in + .srt
  repin-card.mts         rebuild one Agent Card, publish it, setAgentURI again
  sign-bonuz-consent.mts the AI's key signs its bonuz Genesis consent
  check-agent.mts        the venue's public checks on any agent id
  show-tx.mts            print a transaction's outcome
```

## Run it

Node 22+.

```bash
npm install
npx tsx scripts/setup-testnet.mts      # identities, accounts, faucet (writes .secrets/, git-ignored)
npx tsx scripts/register-agents.mts    # registry entries, cards, wallets, CIS-8
npx tsx scripts/demo.mts               # all three cases; or: demo.mts nour | kai | nour-wrong-wallet
npx tsx scripts/demo-ui.mts            # the same run as a live page on http://127.0.0.1:4030
npx tsx scripts/record-demo.mts        # record that page to video/ (headless Chromium, ffmpeg)
npx tsx scripts/caption-video.mts      # burn video/captions.json in as subtitles, write the .srt
npm run typecheck && npm test
```

`.secrets/` holds testnet keys only and is never committed. Everything public lands in `public/`.

The bonuz check calls `verify_ai` on the live bonuz MCP server (`mcp.bonuz.market`). It needs a
real bonuz AI whose certificate wallet is the EVM key bound in CIS-8. `--skip-bonuz` turns that
one check off for a dev run and says so in the output.

## What the venue refuses (tested)

`npm test` covers the checks a venue relies on, with the network mocked
([`test/security.test.ts`](test/security.test.ts)). Each test below fails if its check is loosened:

- an Agent Card whose bytes no longer hash to the on-chain `metadata_hash`, an `http` card, a
  redirect, or a card over 64 KB (cut off while streaming)
- a look-alike bonuz extension URI
- no bonuz certificate, a paused AI, a revoked or not-valid certificate, or a certificate held by
  another wallet
- a CIS-8 key owned by someone else, a revoked key, or an unknown key
- local servers: a foreign `Host` or `Origin` (DNS rebinding, cross-site posts), bad JSON,
  missing fields, or an oversized body

## What is a stand-in on testnet

- **The human's phone.** In production the human scans the request with the Concordium ID app.
  Here the same SDK prover runs headless from the test identity, so the demo can be repeated.
  The proof, the anchors and the verification are the real protocol.
- **Identities** come from Concordium's Test IdP with fictional attributes (one born 1990,
  one born 2011). No real person's data is used anywhere.
- **The facilitator** runs on localhost next to the venue. In production it is a bonuz service.

## Go-live plan

1. **Mainnet registry for bonuz AIs** (weeks 1-2). Every new bonuz AI birth certificate gets a
   CIS-8004 entry on mainnet `<10082,0>`, with its card served from `bonuz.market` and its EVM
   wallet bound with CIS-8. bonuz sponsors the fees. The console gets a "Verified by Concordium" step.
2. **Real 18+ for parents** (weeks 2-4). The parent proves 18+ once with the Concordium ID app
   (a QR code in the console). The audit record is anchored, and bonuz stores only the transaction
   hash. `verify_ai` on `mcp.bonuz.market` returns the Concordium badge and the age-proof anchor.
3. **x402 in CCD and PLT stablecoins** (month 2). bonuz's facilitator becomes a hosted service
   with a sponsor budget per venue. x402 stays **off by default** in production and is switched
   on per venue.
4. **Venues** (months 2-3). The first Dubai venues on bonuz accept agent bookings for 18+ quests,
   with the same checks as this demo.

## License

MIT, Bonuz Inc.
