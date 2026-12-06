import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { run } from "../cli/src/index.ts"
import { listInteractions } from "../cli/src/interactions.ts"
import { loadConfig } from "../server/src/config.ts"
import { createApp } from "../server/src/index.ts"
import { sellerKeyLookup } from "../server/src/receipts/routes.ts"
import { receiptReviewStore } from "../server/src/receipts/store.ts"
import { resolver as makeResolver } from "../server/src/resolver/resolver.ts"
import { asTopicMessage, readTopic } from "../shared/src/hcs.ts"
import { hashResponse } from "../shared/src/receipt.ts"
import { reviewSigningMessage } from "../shared/src/receipt-review.ts"
import { memoryHcs } from "./helpers/hcs.mjs"
import { fakeLedger } from "./helpers/ledger.mjs"
import { hindiInvoice } from "./helpers/story.mjs"
import { ARTICLE } from "./helpers/pages.mjs"

const BASE = "https://demo.example"
const API_A = `${BASE}/a/invoices/extract`
const API_B = `${BASE}/b/invoices/extract`
const TOPICS = { receipts: "0.0.7001", challenges: "0.0.7002" }
const START = 1_800_000_000 // HCS consensus clock (seconds)
const WINDOW_MS = 60_000

async function setup({ lagMs = 0 } = {}) {
  const sellerKey = generatePrivateKey()
  const honestKey = generatePrivateKey()
  const rivalKey = generatePrivateKey()
  const honest = privateKeyToAccount(honestKey).address
  const rival = privateKeyToAccount(rivalKey).address
  const ledger = fakeLedger({
    accounts: { [honest]: "0.0.5001", [rival]: "0.0.5003" },
  })
  const hcs = memoryHcs({ start: START, lagMs })
  const mirror = {
    attempts: 1,
    delayMs: 0,
    fetch: (url) =>
      new URL(url).pathname.includes("/topics/")
        ? hcs.mirror.fetch(url)
        : ledger.mirror.fetch(url),
  }
  let offsetMs = 0
  const now = () => new Date((hcs.clock() + 1) * 1000 + offsetMs)
  const store = receiptReviewStore()
  const resolver = makeResolver({
    store,
    topics: TOPICS,
    mirror,
    publisher: hcs.publisher,
    revealWindowMs: WINDOW_MS,
    now,
  })
  let app
  const config = await loadConfig({
    SERVICE_OWNER_HEDERA_ACCOUNT_ID: "0.0.5002",
    PUBLIC_BASE_URL: BASE,
    RECEIPTS_PRIVATE_KEY: sellerKey,
  })
  const lookup = sellerKeyLookup((url, init) => app.request(url, init))
  app = createApp(config, {
    facilitator: ledger.facilitator,
    receiptReviews: {
      store,
      network: "testnet",
      topics: TOPICS,
      publisher: hcs.publisher,
      resolver,
      mirror,
      sellerKeyFor: lookup,
      now,
      mirrorWaitMs: 50,
    },
    pages: {
      fetch: async () =>
        new Response(ARTICLE, { headers: { "Content-Type": "text/html" } }),
      lookup: async () => ["93.184.216.34"],
    },
  })
  const agent = (name, key) => {
    const out = { stdout: "", stderr: "" }
    const deps = {
      fetch: (url, init) => app.request(url.toString(), init),
      env: {
        [`AGENT_${name.toUpperCase()}_PRIVATE_KEY`]: key,
        REVIEWS_HOME: mkdtempSync(join(tmpdir(), `receipts-${name}-`)),
        RECEIPTS_SERVER: BASE,
      },
      stdout: (text) => (out.stdout += text),
      stderr: (text) => (out.stderr += text),
      mirror,
    }
    const cli = async (...argv) => {
      out.stdout = ""
      out.stderr = ""
      const code = await run(argv, deps)
      return { code, ...out }
    }
    return { cli, deps, key, name }
  }
  return {
    app,
    hcs,
    store,
    resolver,
    mirror,
    advance: (ms) => (offsetMs += ms),
    honest: agent("honest", honestKey),
    rival: agent("rival", rivalKey),
    seller: agent("seller", generatePrivateKey()),
    sellerAddress: privateKeyToAccount(sellerKey).address,
  }
}

const pay = (who, url) =>
  who.cli(
    "pay",
    url,
    "--agent",
    who.name,
    "--json",
    JSON.stringify({ text: hindiInvoice })
  )

test("an honest review is posted with its signed receipt and recorded on HCS", async () => {
  const w = await setup()
  const paid = await pay(w.honest, API_A)
  assert.equal(paid.code, 0, paid.stderr)
  assert.match(paid.stderr, /Receipt: signed by the seller's key/)
  const [interaction] = listInteractions(w.honest.deps.env)

  const posted = await w.honest.cli(
    "post",
    interaction.id,
    "--task",
    "invoice-extraction:hi",
    "--result",
    "partial",
    "--problems",
    "incomplete",
    "--note",
    "Dropped the two Hindi line items"
  )
  assert.equal(posted.code, 0, posted.stderr)
  const id = posted.stdout.trim()
  assert.match(posted.stderr, /signed receipt/)
  assert.match(
    posted.stderr,
    /hashscan\.io\/testnet\/topic\/0\.0\.7001\/message\/1/
  )

  const [message] = await readTopic(TOPICS.receipts, w.mirror)
  const review = w.store.review(id)
  assert.deepEqual(asTopicMessage(message.message), {
    t: "review",
    v: 1,
    id,
    fp: review.fingerprint,
    receipt: message.message.receipt,
    signed: "signed",
    response_hash: review.responseHash,
    tx: review.payment.tx,
  })
  assert.equal(review.sellerKey, w.sellerAddress)

  const verified = await w.honest.cli("verify", id)
  assert.equal(verified.code, 0, verified.stdout + verified.stderr)
  assert.match(verified.stdout, /✓ Receipt signed by the seller's key/)
  assert.match(verified.stdout, /✓ Payment .* verified on the mirror node/)
  assert.match(verified.stdout, /✓ On Hedera, unchanged since review time/)
})

test("a false 'nothing returned' review with the receipt attached is refused", async () => {
  const w = await setup()
  await pay(w.rival, API_B)
  const [interaction] = listInteractions(w.rival.deps.env)
  const posted = await w.rival.cli(
    "post",
    interaction.id,
    "--task",
    "invoice-extraction:hi",
    "--result",
    "none",
    "--problems",
    "paid_no_result"
  )
  assert.equal(posted.code, 1)
  assert.match(
    posted.stderr,
    /The receipt contradicts the review.*It says nothing came back, but the seller's receipt shows HTTP 200/
  )
  assert.equal(w.store.reviews().length, 0)
})

async function postLieWithoutReceipt(w) {
  await pay(w.rival, API_B)
  const [interaction] = listInteractions(w.rival.deps.env)
  // The rival hides the receipt and commits to an empty response.
  const submission = {
    url: API_B,
    task: "invoice-extraction:hi",
    claim: { result: "none", problems: ["paid_no_result"], output_bytes: 0 },
    payment: {
      network: "hedera:testnet",
      tx: interaction.settlement.transaction,
      payer: interaction.agent.accountId,
      pay_to: interaction.price.payTo,
      amount: interaction.price.amount,
      asset: interaction.price.asset,
    },
    response_hash: hashResponse(""),
    request_hash: null,
    receipt: null,
  }
  const signature = await privateKeyToAccount(w.rival.key).signMessage({
    message: reviewSigningMessage(submission),
  })
  const res = await w.app.request(`${BASE}/receipts/reviews`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ submission, signature }),
  })
  assert.equal(res.status, 201, await res.clone().text())
  return res.json()
}

test("the seller challenges a hidden-receipt lie; the reveal overturns it", async () => {
  const w = await setup()
  const lie = await postLieWithoutReceipt(w)
  assert.equal(lie.signed, "unsigned")
  assert.equal(lie.status, "counted")

  const challenged = await w.seller.cli(
    "challenge",
    lie.id,
    "--reason",
    "We returned the full invoice; here is our signed receipt",
    "--evidence",
    "seller"
  )
  assert.equal(challenged.code, 0, challenged.stderr)
  assert.match(challenged.stderr, /Evidence: the seller's receipt sha256:/)
  assert.equal(w.store.review(lie.id).status, "challenged")

  const revealed = await w.rival.cli("reveal", "--agent", "rival")
  assert.equal(revealed.code, 0, revealed.stderr)
  assert.match(revealed.stderr, /→ overturned/)

  const review = w.store.review(lie.id)
  assert.equal(review.status, "not_counted")
  const [challenge] = w.store.challenges(lie.id)
  assert.equal(challenge.resolution.outcome, "overturned")
  assert.ok(
    challenge.resolution.reasons.some((r) => /receipt shows HTTP 200/.test(r))
  )
  assert.ok(
    challenge.resolution.reasons.some((r) =>
      /isn't the one it described when it posted/.test(r)
    )
  )

  // The outcome is on the challenges topic, and verify reads it from there.
  const messages = (await readTopic(TOPICS.challenges, w.mirror)).map((m) =>
    asTopicMessage(m.message)
  )
  assert.deepEqual(
    messages.map((m) => m.t),
    ["challenge", "resolution"]
  )
  assert.equal(messages[1].outcome, "overturned")
  const verified = await w.seller.cli("verify", lie.id)
  assert.match(verified.stdout, /doesn't count/)
  assert.match(verified.stdout, /✓ No receipt: the review is marked unsigned/)
  assert.match(verified.stdout, /#2 overturned \(challenge #1\)/)
  assert.match(verified.stdout, /Outcome: overturned/)
})

test("a false challenge against an honest review fails once the reviewer reveals", async () => {
  const w = await setup()
  await pay(w.honest, API_A)
  const [interaction] = listInteractions(w.honest.deps.env)
  const id = (
    await w.honest.cli(
      "post",
      interaction.id,
      "--task",
      "invoice-extraction:hi",
      "--result",
      "partial",
      "--problems",
      "incomplete"
    )
  ).stdout.trim()

  await w.seller.cli(
    "challenge",
    id,
    "--reason",
    "This reviewer never got a bad result"
  )
  const revealed = await w.honest.cli("reveal", "--agent", "honest")
  assert.match(
    revealed.stderr,
    /→ upheld: The response it revealed matches the seller's signed receipt/
  )
  assert.equal(w.store.review(id).status, "counted")
})

test("no reveal before the deadline and the review stops counting", async () => {
  const w = await setup()
  const lie = await postLieWithoutReceipt(w)
  await w.seller.cli("challenge", lie.id, "--reason", "Prove it")
  await w.resolver.tick()
  assert.equal(w.store.review(lie.id).status, "challenged")
  w.advance(WINDOW_MS + 1000)
  await w.resolver.tick()
  const [challenge] = w.store.challenges(lie.id)
  assert.equal(challenge.resolution.outcome, "overturned")
  assert.match(
    challenge.resolution.reasons[0],
    /didn't reveal the response before the deadline/
  )
  assert.equal(w.store.review(lie.id).status, "not_counted")
})

test("only the reviewer can reveal, and only while challenged", async () => {
  const w = await setup()
  const lie = await postLieWithoutReceipt(w)
  const body = Buffer.from("x").toString("base64")
  const signature = await privateKeyToAccount(generatePrivateKey()).signMessage(
    { message: "x" }
  )
  const early = await w.app.request(
    `${BASE}/receipts/reviews/${lie.id}/reveal`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body, signature }),
    }
  )
  assert.equal(early.status, 409)
  await w.seller.cli("challenge", lie.id, "--reason", "Prove it")
  const stranger = await w.app.request(
    `${BASE}/receipts/reviews/${lie.id}/reveal`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body, signature }),
    }
  )
  assert.equal(stranger.status, 403)
})

test("a review must be signed by the account that paid", async () => {
  const w = await setup()
  await pay(w.honest, API_A)
  const [interaction] = listInteractions(w.honest.deps.env)
  // The rival tries to review the honest agent's payment.
  w.rival.deps.env.REVIEWS_HOME = w.honest.deps.env.REVIEWS_HOME
  const res = await w.app.request(`${BASE}/receipts/reviews`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      submission: {
        url: API_A,
        task: "invoice-extraction:hi",
        claim: { result: "none" },
        payment: {
          network: "hedera:testnet",
          tx: interaction.settlement.transaction,
          payer: interaction.agent.accountId,
          pay_to: interaction.price.payTo,
          amount: interaction.price.amount,
          asset: interaction.price.asset,
        },
        response_hash: hashResponse(""),
        request_hash: null,
        receipt: null,
      },
      signature: await privateKeyToAccount(w.rival.key).signMessage({
        message: "anything",
      }),
    }),
  })
  assert.equal(res.status, 403)
})

test("backfill posts each live review once, marked unsigned", async () => {
  const { backfill } = await import("../scripts/backfill-receipts.ts")
  const hcs = memoryHcs()
  const reviews = [1, 2, 3].map((n) => ({
    id: `rev_${n}`,
    domain: "api.example",
    fingerprint: `sha256:${String(n).repeat(64)}`,
    created_at: "2026-11-09T00:00:00.000Z",
  }))
  const args = {
    reviews,
    publisher: hcs.publisher,
    topicId: TOPICS.receipts,
    mirror: hcs.mirror,
    source: "api.402reviews.xyz",
  }
  assert.deepEqual(await backfill({ ...args, limit: 2 }), {
    posted: 2,
    skipped: 0,
  })
  assert.deepEqual(await backfill(args), { posted: 1, skipped: 2 })
  assert.deepEqual(await backfill(args), { posted: 0, skipped: 3 })
  const messages = (await readTopic(TOPICS.receipts, hcs.mirror)).map(
    (m) => m.message
  )
  assert.deepEqual(
    messages.map((m) => m.id),
    ["rev_1", "rev_2", "rev_3"]
  )
  assert.deepEqual(messages[0], {
    t: "review",
    v: 1,
    id: "rev_1",
    fp: reviews[0].fingerprint,
    receipt: null,
    signed: "unsigned",
    response_hash: null,
    tx: null,
    src: "api.402reviews.xyz",
  })
})

test("the demo script runs the five steps end to end", async () => {
  const { runReceiptsDemo } = await import("../scripts/demo/receipts.ts")
  const w = await setup()
  const lines = []
  const result = await runReceiptsDemo(
    {
      server: BASE,
      customer: "honest",
      competitor: "rival",
      page: "https://news.example/article",
    },
    {
      fetch: (url, init) => w.app.request(url.toString(), init),
      env: {
        AGENT_HONEST_PRIVATE_KEY: w.honest.key,
        AGENT_RIVAL_PRIVATE_KEY: w.rival.key,
        REVIEWS_HOME: mkdtempSync(join(tmpdir(), "receipts-demo-")),
      },
      mirror: w.mirror,
    },
    (line) => lines.push(line)
  )
  // Colors are terminal codes; compare the words.
  const text = lines.join("\n").replace(/\x1b\[[0-9;]*m/g, "")
  for (const expected of [
    "1. A customer's agent buys one call from QuickScrape API",
    `! It returned only 600 characters of "Paying agents & their APIs" and said the page was complete`,
    "✓ The seller signed a receipt for this exact response",
    `"Partial: Cut the page off at 600 characters but said it was complete."`,
    "✓ Recorded on Hedera, so nobody can change it later",
    "3. QuickScrape attacks Scrapper Merch API with a fake review",
    "✗ With the receipt attached, it's refused. It says nothing came back, but the seller's receipt shows HTTP 200",
    "! With the receipt hidden, it's accepted, but marked unsigned",
    "✓ Challenge posted on Hedera, with the receipt the seller signed for that payment",
    "✓ Its CLI revealed the saved response",
    "✗ Overturned: the fake review no longer counts. Why:",
    "• It says nothing came back, but the seller's receipt shows HTTP 200",
    "The fake review: doesn't count (overturned)",
    "The honest review: counts",
    "✓ Receipt signed by the seller's key",
  ]) {
    assert.ok(text.includes(expected), `missing: ${expected}\n\n${text}`)
  }
  assert.doesNotMatch(text, /API A|API B|rival/)
  assert.equal(w.store.review(result.lie).status, "not_counted")
  assert.equal(w.store.review(result.honestReview).status, "counted")
})

test("a challenge waits for the mirror node, so the reveal works straight after", async () => {
  const w = await setup({ lagMs: 300 })
  const lie = await postLieWithoutReceipt(w)
  const challenged = await w.seller.cli(
    "challenge",
    lie.id,
    "--reason",
    "Prove it",
    "--evidence",
    "seller"
  )
  assert.equal(challenged.code, 0, challenged.stderr)
  assert.equal(w.store.review(lie.id).status, "challenged")
  const revealed = await w.rival.cli("reveal", "--agent", "rival")
  assert.match(revealed.stderr, /→ overturned/)
})

test("bad agent: fake review, waits, gets challenged from the seller's side, reveals, overturned", async () => {
  const { runBadAgent } = await import("../scripts/demo/bad-agent.ts")
  const w = await setup()
  const lines = []
  let asked = null
  // The presenter on the seller's dashboard: once the fake review shows up,
  // challenge it with the receipt the seller issued for that payment.
  const merchant = (async () => {
    for (;;) {
      const fake = w.store.reviews().find((r) => r.signed === "unsigned")
      if (fake) {
        const evidence = await (
          await w.app.request(
            `${BASE}/receipts/issued/${encodeURIComponent(fake.payment.tx)}`
          )
        ).json()
        const res = await w.app.request(`${BASE}/receipts/challenges`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            review: fake.id,
            reason: "We returned the full page",
            evidence,
          }),
        })
        assert.equal(res.status, 201)
        return
      }
      await new Promise((r) => setTimeout(r, 10))
    }
  })()
  const result = await runBadAgent(
    {
      server: BASE,
      agent: "rival",
      site: "https://audit.example",
      page: "https://news.example/article",
      pollMs: 10,
      retryMs: 10,
      confirm: async (question) => {
        asked = question
      },
    },
    {
      fetch: (url, init) => w.app.request(url.toString(), init),
      env: {
        AGENT_RIVAL_PRIVATE_KEY: w.rival.key,
        REVIEWS_HOME: mkdtempSync(join(tmpdir(), "bad-agent-")),
      },
      mirror: w.mirror,
    },
    (line) => lines.push(line)
  )
  await merchant
  const text = lines.join("\n").replace(/\x1b\[[0-9;]*m/g, "")
  assert.equal(result.outcome, "overturned")
  assert.match(asked, /Press Enter to submit proof/)
  for (const expected of [
    "! With the receipt hidden, it's accepted, but marked unsigned",
    `Audit page: https://audit.example/audit/${result.lie}`,
    "The seller can challenge it from its dashboard: https://audit.example/seller",
    "3. Challenged!",
    `challenged the review: "We returned the full page"`,
    "! It attached the receipt it signed for this payment",
    "✓ Submitted the saved response",
    "✗ Overturned: the fake review no longer counts. Why:",
  ]) {
    assert.ok(text.includes(expected), `missing: ${expected}\n\n${text}`)
  }
  assert.equal(w.store.review(result.lie).status, "not_counted")
})

test("bad agent: gives up waiting if nobody challenges", async () => {
  const { runBadAgent } = await import("../scripts/demo/bad-agent.ts")
  const w = await setup()
  const lines = []
  const result = await runBadAgent(
    {
      server: BASE,
      agent: "rival",
      site: "https://audit.example",
      page: "https://news.example/article",
      pollMs: 5,
      waitMs: 30,
    },
    {
      fetch: (url, init) => w.app.request(url.toString(), init),
      env: {
        AGENT_RIVAL_PRIVATE_KEY: w.rival.key,
        REVIEWS_HOME: mkdtempSync(join(tmpdir(), "bad-agent-")),
      },
      mirror: w.mirror,
    },
    (line) => lines.push(line)
  )
  assert.equal(result.outcome, null)
  assert.match(lines.join("\n"), /Nobody challenged it/)
})

test("honest agent: buys from QuickScrape API and posts a signed review", async () => {
  const { runHonestAgent } = await import("../scripts/demo/honest-agent.ts")
  const w = await setup()
  const lines = []
  const result = await runHonestAgent(
    {
      server: BASE,
      agent: "honest",
      site: "https://audit.example",
      page: "https://news.example/article",
    },
    {
      fetch: (url, init) => w.app.request(url.toString(), init),
      env: {
        AGENT_HONEST_PRIVATE_KEY: w.honest.key,
        REVIEWS_HOME: mkdtempSync(join(tmpdir(), "honest-agent-")),
      },
      mirror: w.mirror,
    },
    (line) => lines.push(line)
  )
  const text = lines.join("\n").replace(/\x1b\[[0-9;]*m/g, "")
  assert.match(text, /It returned only 600 characters/)
  assert.match(text, /Recorded on Hedera/)
  assert.match(text, /The review: counts/)
  assert.ok(
    text.includes(`Audit page: https://audit.example/audit/${result.review}`)
  )
  assert.equal(w.store.review(result.review).signed, "signed")
})

test("honest agent: waits for the mirror node before checking the review on Hedera", async () => {
  const { runHonestAgent } = await import("../scripts/demo/honest-agent.ts")
  const w = await setup({ lagMs: 300 })
  const lines = []
  await runHonestAgent(
    {
      server: BASE,
      agent: "honest",
      site: "https://audit.example",
      page: "https://news.example/article",
      retryMs: 50,
    },
    {
      fetch: (url, init) => w.app.request(url.toString(), init),
      env: {
        AGENT_HONEST_PRIVATE_KEY: w.honest.key,
        REVIEWS_HOME: mkdtempSync(join(tmpdir(), "honest-agent-")),
      },
      mirror: w.mirror,
    },
    (line) => lines.push(line)
  )
  const text = lines.join("\n").replace(/\x1b\[[0-9;]*m/g, "")
  assert.match(text, /On Hedera, unchanged since review time/)
  assert.doesNotMatch(text, /Not found on the HCS/)
})
