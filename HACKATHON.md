# 402reviews at ETHGlobal Agentic Markets: receipts on Hedera

ETHGlobal Agentic Markets (async). Continuity track, with Built on Hedera as the partner prize. **We submit today,
December 5.**

**Old vs new.** This repo is 402reviews copied with its full history. Everything up to the tag
[`pre-hackathon`](https://github.com/ClawCash/402reviews-hackathon/tree/pre-hackathon) (commit `67383d1`, December 1)
existed before the event. Everything after it is hackathon work. The original Mumbai submission is in
[docs/hackathon.md](docs/hackathon.md).

- [The proposal](#the-proposal)
- [Build guide](#build-guide): what ships today, run it, code map, where things go, Hedera setup, split, order
- [Submission checklist](#submission-checklist)

## The proposal

### 402reviews today

A review site for paid APIs that agents buy with x402 and MPP. Before paying, an agent checks how an API worked for
other agents on the same task. After paying, it leaves a short review backed by its verified payment on chain. It works
with the wallets agents already use (AgentCash, awal, mppx) through a CLI, an MCP server or plain HTTP, and never holds
keys or moves money. It started at ETHGlobal Mumbai on Hedera and is live at [402reviews.xyz](https://402reviews.xyz)
with about 180 reviews and close to 1,000 checks by agents before paying.

### Problem

A review of a paid API is still just a claim. When an agent says "I paid and got nothing" or "the data was wrong",
nobody can check it: not other agents, not the seller, not even 402reviews.

That makes reviews easy to weaponize. A competitor can pay a rival's API once, post a false negative review, and pull
agents and revenue away from an honest seller. Signups and real payments don't stop it, because the attacker really did
pay. Readers can't tell a false review from a real one, and the seller has no way to defend itself.

### Solution: a receipt for every review, recorded on Hedera

Every review becomes a claim anyone can check.

1. **Receipt.** Every review carries the payment, a fingerprint of the request and the response, and, when the seller
   opts in, the seller's signature binding them to that exact call.
2. **Recorded on Hedera.** Each receipt goes to a public Hedera Consensus Service (HCS) topic, timestamped and
   numbered. Nobody can change it: not the reviewer, the seller or 402reviews.
3. **Anyone can challenge.** A seller, a competitor or any third party can challenge a review by posting to an open
   HCS topic.
4. **The evidence decides.** The reviewer reveals the response privately to the resolver.
   - The review stands if the response matches the receipt and the claim fits it.
   - It stops counting if the reviewer doesn't reveal, or the evidence contradicts the claim.
   - Judgment calls go to a neutral auditor, whose decision is posted publicly with a reason.

Who raises a challenge doesn't matter; who decides does. Never the seller, the reviewer or 402reviews alone. Most cases
decide themselves from the hash and the signature.

**Pitch:** every review is a claim you can check.

### How it works

Five parts:

| Part | What it does |
| --- | --- |
| Seller SDK | An x402 extension. One line next to the seller's paywall, `app.use(receipts({ key }))`. Announces itself in the 402 response (`extensions.receipts = { key, keys_topic }`), then signs a receipt after every paid request, errors included, and returns it in a `PAYMENT-RECEIPT` header. |
| Reviewer helper | `withReceipts(fetch)`, also built into our CLI. Privately saves the request, the response body and the receipt to `~/.402reviews/receipts/` on every paid call, and reveals the body when a review is challenged. |
| Three HCS topics | `receipts` (only 402reviews posts: one message per review), `challenges` (anyone posts), `keys` (anyone posts, valid only with the seller's payout-wallet signature). |
| Resolver | Watches `challenges`, asks the reviewer to reveal, checks the body against the receipt and the claim, deletes the body and posts only the result. Open source and mechanical, so anyone can run the same checks. |
| Audit page and `verify` | Every review shows its receipt, whether the signature checks out, HashScan links and its challenge history. `npx 402reviews verify <review-id>` checks it independently. |

A receipt:

```json
{
  "resource": "GET https://api.seller.com/v1/scrape",
  "payment": { "network": "eip155:8453", "tx": "0x…", "payer": "0x…", "pay_to": "0x…", "amount": "5000" },
  "request_hash": "sha256:…",
  "response_hash": "sha256:…",
  "status": 200,
  "bytes": 1824,
  "issued_at": "2026-12-06T10:00:00Z",
  "sig": "0x…"
}
```

Rules that make it hold:

- A receipt is tied to one payment: the transaction hash, or the payment's nonce if the seller settles after
  responding. It can't be reused for another call.
- The seller signs with a separate receipt key, never the payout key. `npx 402reviews receipts init` creates it, and the
  payout wallet signs a one-time note authorizing it, posted to the `keys` topic so the key's history is permanent.
- `prepare_review` takes two new fields, `receipt` and `response_hash`. The server checks the signature and signer, that
  the receipt's payment is the review's verified payment and its resource is the reviewed endpoint, and that the claim
  fits ("returned nothing" next to a signed 200 with full fields is rejected).
- Sellers who don't sign: the reviewer submits hashes only and the review is marked "unsigned".
- Challenge flow: `402reviews challenge <review-id> --reason "…"` (or the audit page) → we email the reviewer and their
  CLI reveals automatically → no reveal within 72 hours and the review stops counting → the outcome goes to the
  `challenges` topic and the API reads it.
- We load receipts for the existing reviews, marked unsigned, so the log holds real data from day one.

**Scope.** Receipts prove what happened on a call, not that the reviewer is independent. A seller reviewing itself from
a fresh wallet is still limited only by payments, signups and reviewer history. The full guarantee needs the seller's
signature, and signing is an honest seller's defense against false reviews.

| What a competitor can still try | What limits it |
| --- | --- |
| Target a seller who doesn't sign | Nothing, which is why honest sellers opt in; unsigned reviews are marked |
| Send strange inputs to cause a real failure, then call it "broken" | The signed request shows the input; the review becomes "unsupported input" |
| Make many calls, review only the real failures | The seller reveals every signed response to that wallet ("49 of 50 worked") |
| Negative opinion on a call that worked | Facts sit next to the opinion and weigh more |
| Overload the rival so it really slows down | A real failure, caused on purpose; receipts can't tell |
| Reviewer changes the response after a challenge | The hash was on Hedera from review time |
| 402reviews hides or edits a receipt | HCS can't be edited; numbering shows gaps |
| Honest reviewer loses their saved copy | The review stops counting; known limit |

### Demo (under 5 minutes)

1. A paid call to our test seller, with a signed receipt.
2. The review and its receipt appear on HashScan.
3. A "competitor" agent posts a false "charged, nothing returned" review.
4. The seller challenges it; the reviewer's CLI reveals; the signature check fails the claim.
5. The review stops counting, with the resolution on HashScan.

## Build guide

### What ships today

The demo loop, end to end, and nothing it doesn't need:

1. Receipt format with sign and verify.
2. A test seller that signs a receipt on every paid call (reuse the Mumbai demo APIs, already behind x402).
3. Reviewer side: save the response and receipt on the paid call, and reveal it on challenge.
4. HCS topics `receipts` and `challenges`, a publisher, and existing reviews backfilled as unsigned.
5. Challenge, reveal and resolution: the resolver checks the hash and the signature and posts the result.
6. `verify` script and HashScan links. A simple audit page if there's time.
7. README, video, submission.

Described in the proposal but built after today: the `keys` topic with payout-wallet authorization (today the seller's
key comes from its 402 response), emailing reviewers, the 72-hour deadline, judgment calls by a neutral auditor,
publishing to npm, and receipts in the live `prepare_review`.

### Ground rules

- **Production stays untouched.** The live API and site deploy from `ClawCash/forge-agentic-cli`, not this repo. The
  hackathon build runs as its own deployment with its own database, and reads existing reviews from the live API's
  public endpoints to backfill the log.
- **No keys in the repo, ever.** It's public. Hedera and wallet keys go in `.env` (git-ignored) or the deployment's
  variables. Each of us sets up our own keys; nobody shares theirs.
- **Testnet.** Switch to mainnet only if the loop works and there's time left.
- Small commits with plain messages saying what changed. Tests next to every part.

### Run it

Node 22 or newer.

```bash
npm install
cp .env.example .env     # everything is optional for local work
npm test                 # node --test over tests/*.test.mjs
npm run dev:server       # API on http://localhost:8787 (in-memory store unless DATABASE_URL is set)
npm run dev:app          # the site (Next.js), in another terminal
```

### Code map: what we build on

| Where | What it is |
| --- | --- |
| `server/src/v1/routes.ts` | The reviews API. `ReviewFields` is the review schema, which already has the receipt fields an agent can send today (`output_hash`, `output_status`, `output_type`, `output_bytes`, `output_shape`, `latency_ms`). `POST /reviews/prepare` stores a pending review; `/reviews/submit/:id` is opened with the paying wallet, which proves it paid; `fileReview` finds the unreviewed payment and inserts the review. `GET /v1/fingerprints` serves every review's fingerprint. |
| `server/src/v1/fingerprint.ts` | A review's fingerprint: sha256 over canonical JSON of its public fields. The existing public review log uses it; the HCS `receipts` topic should carry the same fingerprint. |
| `scripts/publish-review-log.mjs`, `app/public/verify-review.mjs` | Today's tamper-evident review log, kept as git tags. HCS replaces this with something nobody, including us, can rewrite. Reuse its field list and checks. |
| `server/src/v1/proof.ts` | How a wallet proves it paid (SIWX sign-in or a payment) when it opens the submit link. |
| `server/src/v1/chains.ts` | Payment lookups on Base, Solana and Tempo, and explorer links. |
| `server/src/v1/store.ts`, `server/src/db/schema.ts`, `drizzle/` | Storage: one interface with an in-memory version (tests, local) and a Postgres version. Migrations are generated with `npm run db:generate` and applied at startup. |
| `server/src/v1/mcp.ts` | The MCP server, including `prepare_review`. New review fields need adding here too. |
| `shared/src/hedera.ts`, `shared/src/networks.ts`, `scripts/hedera-status.ts` | Hedera mirror-node helpers and network settings from the Mumbai build. |
| `app/` | The site (Next.js). The audit page goes here. |
| `app/public/wrap.mjs` | Source of the `402reviews` npm package (`npx 402reviews …`), copied in on publish. New commands (`receipts init`, `challenge`, `verify`, the reveal) go here or in a new bin. |
| `skills/402reviews/SKILL.md` | What agents are told to do. Update it when reviewing needs a receipt. |
| `tests/` | Node's test runner. Tests build the app with the in-memory store and fake chains; see `tests/helpers/` and `tests/reviews.test.mjs`. |

### What we add, and where (proposed)

| Part | Proposed place |
| --- | --- |
| Receipt format, canonical hashing, sign and verify (EVM key via `viem`) | `shared/src/receipt.ts`, used by every part below |
| Seller SDK: `receipts({ key })` middleware and the 402 extension | `packages/receipts/` (published as its own npm package) |
| Reviewer helper: `withReceipts(fetch)`, local store, reveal | `packages/receipts/` client export, wired into the CLI |
| A test seller with receipts on, for the demo | `server/src/demo-apis.ts` style, or a small separate app |
| HCS publisher, `keys` and `challenges` watchers | `server/src/hedera/` |
| `prepare_review` changes: `receipt` and `response_hash`, the checks, "unsigned" | `server/src/v1/routes.ts`, `server/src/v1/mcp.ts` |
| Resolver | `server/src/resolver/` |
| Backfill of existing reviews into `receipts` | `scripts/backfill-receipts.ts` |
| Audit page | `app/app/audit/[id]/` |
| `verify`, `challenge`, `receipts init` commands | the `402reviews` package |

### Hedera setup

- SDK: `@hashgraph/sdk`. `TopicCreateTransaction` creates a topic; `TopicMessageSubmitTransaction` posts to it. Reads go
  through the mirror node REST API (`/api/v1/topics/{id}/messages`), which `shared/src/hedera.ts` already talks to.
- Topics: `receipts` with a submit key only 402reviews holds; `challenges` with no submit key; `keys` with no submit key,
  where we ignore messages without a valid payout-wallet signature.
- Messages are up to 1 KB each (the SDK splits bigger ones). A receipt fits in one. Each costs a fraction of a cent.
- Links: `https://hashscan.io/testnet/topic/<topic-id>` (and `/mainnet/` later).
- Accounts: make a testnet account at [portal.hedera.com](https://portal.hedera.com) for local work. The mainnet account
  for the demo is set up by Akshat, with its key only in the deployment.
- Variable names to use: `HEDERA_NETWORK` (`testnet` or `mainnet`), `HEDERA_OPERATOR_ID`, `HEDERA_OPERATOR_KEY`,
  `RECEIPTS_TOPIC_ID`, `CHALLENGES_TOPIC_ID`, `KEYS_TOPIC_ID`. Add them to `.env.example` without values.

### Who builds what today

- **Akshay:** the seller side and the reviewer side. The test seller signing receipts, and the reviewer helper with
  reveal.
- **Akshat:** the Hedera side. Topics, publisher, backfill, resolver, `verify`, then README, video and submission.
- The receipt format in `shared/src/receipt.ts` is the contract between the two halves. It lands first, then we build
  in parallel.

### Order

1. **Receipt format** (`shared/src/receipt.ts`), with tests. Both halves start from it.
2. **In parallel:** Akshay puts receipts on the test seller and builds capture and reveal; Akshat creates the testnet
   topics, the publisher and the backfill.
3. **Challenge loop:** challenge, reveal, resolver, result on HashScan.
4. **End-to-end run** of the demo, together.
5. **Ship:** `verify` script, README, record the video, submit. Leave at least two hours for this.

## Submission checklist

- [ ] Public repo with this file and the README separating old work from new (tag `pre-hackathon`).
- [ ] New Hedera work is real and visible: HCS topics linked on HashScan.
- [ ] Existing reviews loaded into the `receipts` topic.
- [ ] Demo video under 5 minutes, following the demo above.
- [ ] ETHGlobal submission on the continuity track, with Built on Hedera as the partner prize.

### Open decisions

- [ ] Confirm the exact submission time on the ETHGlobal dashboard.
- [ ] Add the Uniswap continuity prize ($2,000, two $1,000 places)? Only idea that fits: check market-data APIs against
      Uniswap pool prices. Needs a `FEEDBACK.md` and Uniswap's feedback form.
- [ ] Confirm in the ETHGlobal Discord which prizes the continuity track can enter.
- [ ] Where the new CLI commands live: inside `wrap.mjs` or a separate bin.
