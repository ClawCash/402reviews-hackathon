// A local API for working on the audit pages without spending testnet funds:
// the real receipts API with the tests' fake ledger and fake HCS, seeded by
// running the demo story, served on :8790.
//
//   node --experimental-strip-types scripts/demo/audit-fixture.mjs
//   RECEIPTS_API_URL=http://localhost:8790 npm run dev:app
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { serve } from "@hono/node-server"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"

const R = new URL("../..", import.meta.url).href.replace(/\/$/, "")
const { loadConfig } = await import(`${R}/server/src/config.ts`)
const { createApp } = await import(`${R}/server/src/index.ts`)
const { sellerKeyLookup } = await import(`${R}/server/src/receipts/routes.ts`)
const { receiptReviewStore } = await import(`${R}/server/src/receipts/store.ts`)
const { resolver: makeResolver } = await import(
  `${R}/server/src/resolver/resolver.ts`
)
const { runReceiptsDemo } = await import(`${R}/scripts/demo/receipts.ts`)
const { run } = await import(`${R}/cli/src/index.ts`)
const { listInteractions } = await import(`${R}/cli/src/interactions.ts`)
const { memoryHcs } = await import(`${R}/tests/helpers/hcs.mjs`)
const { fakeLedger } = await import(`${R}/tests/helpers/ledger.mjs`)

const BASE = "https://demo.example"
const TOPICS = { receipts: "0.0.11745711", challenges: "0.0.11745714" }
const keys = { honest: generatePrivateKey(), rival: generatePrivateKey() }
const ledger = fakeLedger({
  accounts: {
    [privateKeyToAccount(keys.honest).address]: "0.0.5001",
    [privateKeyToAccount(keys.rival).address]: "0.0.5003",
  },
})
const hcs = memoryHcs({ start: Math.floor(Date.now() / 1000) })
const mirror = {
  attempts: 1,
  delayMs: 0,
  fetch: (url) =>
    new URL(url).pathname.includes("/topics/")
      ? hcs.mirror.fetch(url)
      : ledger.mirror.fetch(url),
}
const store = receiptReviewStore()
const resolver = makeResolver({
  store,
  topics: TOPICS,
  mirror,
  publisher: hcs.publisher,
  revealWindowMs: 300_000,
})
let app
const config = await loadConfig({
  SERVICE_OWNER_HEDERA_ACCOUNT_ID: "0.0.5002",
  PUBLIC_BASE_URL: BASE,
  RECEIPTS_PRIVATE_KEY: generatePrivateKey(),
})
app = createApp(config, {
  facilitator: ledger.facilitator,
  receiptReviews: {
    store,
    network: "testnet",
    topics: TOPICS,
    publisher: hcs.publisher,
    resolver,
    mirror,
    sellerKeyFor: sellerKeyLookup((u, i) => app.request(u, i)),
  },
})
const env = {
  AGENT_HONEST_PRIVATE_KEY: keys.honest,
  AGENT_RIVAL_PRIVATE_KEY: keys.rival,
  REVIEWS_HOME: mkdtempSync(join(tmpdir(), "audit-fixture-")),
  RECEIPTS_SERVER: BASE,
}
const deps = {
  fetch: (u, i) => app.request(u.toString(), i),
  env,
  mirror,
  stdout: () => {},
  stderr: () => {},
}
const result = await runReceiptsDemo(
  { server: BASE, customer: "honest", competitor: "rival" },
  deps,
  () => {}
)
// A false challenge on the honest review, which the reveal defeats.
await run(
  [
    "challenge",
    result.honestReview,
    "--reason",
    "This agent never got a bad result from us",
  ],
  deps
)
await run(["reveal", "--agent", "honest"], deps)
// One more honest review, still open to challenge... and one challenged, awaiting reveal.
await run(
  [
    "pay",
    `${BASE}/b/invoices/extract`,
    "--agent",
    "honest",
    "--json",
    JSON.stringify({ text: "Invoice INV-9\nTotal: 10.00" }),
  ],
  deps
)
const last = listInteractions(env)
  .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
  .at(-1)
await run(
  [
    "post",
    last.id,
    "--task",
    "invoice-extraction:en",
    "--result",
    "full",
    "--note",
    "All fields correct",
  ],
  deps
)
// A fresh fake review nobody has challenged yet, for the seller dashboard.
const { kit } = await import(`${R}/scripts/demo/kit.ts`)
const pending = await kit(BASE, deps, () => {}).fakeReview("rival")

serve({ fetch: app.fetch, port: 8790 })
console.log(`unchallenged fake review: ${pending.id}`)
console.log(
  `fixture ready on http://localhost:8790 honest=${result.honestReview} lie=${result.lie}`
)
