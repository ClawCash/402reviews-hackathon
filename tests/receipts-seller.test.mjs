import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { decodePaymentRequiredHeader } from "@x402/core/http"
import { x402ResourceServer } from "@x402/core/server"
import { ExactHederaScheme } from "@x402/hedera/exact/server"
import { paymentMiddleware } from "@x402/hono"
import { Hono } from "hono"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { run } from "../cli/src/index.ts"
import { memoryReceiptLog, receipts } from "../packages/receipts/src/seller.ts"
import { mirrorTransactionId } from "../shared/src/hedera.ts"
import {
  hashRequest,
  hashResponse,
  RECEIPT_HEADER,
  verifyReceipt,
} from "../shared/src/receipt.ts"
import {
  FAKE_TX,
  fakeFacilitator,
  fakeMirror,
  HEDERA,
  USDC,
  usdcTransfer,
} from "./helpers/payments.mjs"

const agentKey = generatePrivateKey()
const agentAddress = privateKeyToAccount(agentKey).address
const agentAccount = "0.0.5001"
const merchant = "0.0.5002"
const receiptKey = privateKeyToAccount(generatePrivateKey())
const BASE = "https://seller.test"

function signingSeller({ status = 200 } = {}) {
  const log = memoryReceiptLog()
  const server = new x402ResourceServer(fakeFacilitator()).register(
    HEDERA,
    new ExactHederaScheme({
      defaultAssets: { [HEDERA]: { asset: USDC, decimals: 6 } },
    })
  )
  const app = new Hono()
  app.use(receipts({ key: receiptKey, onReceipt: log.add }))
  app.use(
    paymentMiddleware(
      {
        "POST /paid": {
          accepts: {
            scheme: "exact",
            price: "$0.01",
            network: HEDERA,
            payTo: merchant,
          },
          resource: `${BASE}/paid`,
          description: "test",
        },
      },
      server
    )
  )
  app.post("/paid", async (c) => {
    const input = await c.req.json()
    return c.json({ echo: input, items: [1, 2, 3] }, status)
  })
  return { app, log, fetch: (url, init) => app.request(url.toString(), init) }
}

function harness(seller) {
  const out = { stdout: "", stderr: "" }
  const home = mkdtempSync(join(tmpdir(), "receipts-test-"))
  const deps = {
    fetch: seller.fetch,
    env: { AGENT_A_PRIVATE_KEY: agentKey, REVIEWS_HOME: home },
    stdout: (text) => (out.stdout += text),
    stderr: (text) => (out.stderr += text),
    mirror: fakeMirror({
      accounts: { [agentAddress]: agentAccount },
      transactions: {
        [mirrorTransactionId(FAKE_TX)]: usdcTransfer({
          from: agentAccount,
          to: merchant,
          amount: 10000,
        }),
      },
    }),
  }
  return { deps, out, home }
}

const savedInteraction = (home) => {
  const dir = join(home, "interactions")
  const id = readdirSync(dir)
    .find((n) => n.endsWith(".json"))
    .replace(".json", "")
  return {
    interaction: JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8")),
    body: readFileSync(join(dir, `${id}.body`)),
    request: readFileSync(join(dir, `${id}.request`), "utf8"),
  }
}

test("the 402 response announces the receipt key", async () => {
  const seller = signingSeller()
  const res = await seller.app.request(`${BASE}/paid`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  })
  assert.equal(res.status, 402)
  const required = decodePaymentRequiredHeader(
    res.headers.get("PAYMENT-REQUIRED")
  )
  assert.deepEqual(required.extensions.receipts, { key: receiptKey.address })
  assert.equal(required.accepts[0].payTo, merchant)
})

test("a paid call returns a signed receipt the reviewer saves", async () => {
  const seller = signingSeller()
  const { deps, out, home } = harness(seller)
  const input = '{"text":"hi"}'
  const code = await run(
    ["pay", `${BASE}/paid?lang=en`, "--agent", "a", "--json", input],
    deps
  )
  assert.equal(code, 0, out.stderr)
  assert.match(
    out.stderr,
    new RegExp(`Receipt: signed by the seller's key ${receiptKey.address}`)
  )

  const { interaction, body, request } = savedInteraction(home)
  const receipt = interaction.receipt
  assert.equal(interaction.receiptKey, receiptKey.address)
  assert.deepEqual(interaction.receiptCheck, {
    status: "signed",
    signer: receiptKey.address,
  })
  assert.equal(request, input)
  assert.equal(receipt.resource, `POST ${BASE}/paid`)
  assert.deepEqual(receipt.payment, {
    network: HEDERA,
    tx: FAKE_TX,
    payer: agentAccount,
    pay_to: merchant,
    amount: "10000",
    asset: USDC,
  })
  assert.equal(receipt.status, 200)
  assert.equal(receipt.response_hash, hashResponse(body))
  assert.equal(receipt.bytes, body.byteLength)
  assert.equal(
    receipt.request_hash,
    hashRequest({ method: "POST", url: `${BASE}/paid?lang=en`, body: input })
  )
  assert.equal(
    (await verifyReceipt(receipt, { key: receiptKey.address })).status,
    "signed"
  )
  // The seller kept the same receipt, findable by payment.
  assert.deepEqual(seller.log.get(FAKE_TX), receipt)
})

test("no receipt when the handler fails and nothing is charged", async () => {
  const seller = signingSeller({ status: 500 })
  const { deps, home } = harness(seller)
  await run(["pay", `${BASE}/paid`, "--agent", "a", "--json", "{}"], deps)
  const { interaction } = savedInteraction(home)
  assert.equal(interaction.response.status, 500)
  assert.equal(interaction.receipt, null)
  assert.equal(seller.log.all().length, 0)
})

test("unpaid routes pass through untouched", async () => {
  const app = new Hono()
  app.use(receipts({ key: receiptKey }))
  app.get("/free", (c) => c.json({ ok: true }))
  const res = await app.request("/free")
  assert.equal(res.status, 200)
  assert.equal(res.headers.get(RECEIPT_HEADER), null)
  assert.deepEqual(await res.json(), { ok: true })
})

test("the demo APIs sign receipts when RECEIPTS_PRIVATE_KEY is set", async () => {
  const { loadConfig } = await import("../server/src/config.ts")
  const { createApp } = await import("../server/src/index.ts")
  const key = generatePrivateKey()
  const config = await loadConfig({
    SERVICE_OWNER_HEDERA_ACCOUNT_ID: merchant,
    PUBLIC_BASE_URL: "https://demo.example",
    RECEIPTS_PRIVATE_KEY: key,
  })
  const app = createApp(config, { facilitator: fakeFacilitator() })
  const seller = { fetch: (url, init) => app.request(url.toString(), init) }
  const { deps, out, home } = harness(seller)
  const code = await run(
    [
      "pay",
      "https://demo.example/b/invoices/extract",
      "--agent",
      "a",
      "--json",
      '{"text":"Invoice INV-1\\nTotal: 10.00"}',
    ],
    deps
  )
  assert.equal(code, 0, out.stderr)
  const { interaction } = savedInteraction(home)
  assert.equal(interaction.receiptCheck.status, "signed")
  assert.equal(interaction.receipt.signer, privateKeyToAccount(key).address)
  assert.equal(
    interaction.receipt.resource,
    "POST https://demo.example/b/invoices/extract"
  )

  const issued = await app.request(
    `/receipts/issued/${encodeURIComponent(FAKE_TX)}`
  )
  assert.equal(issued.status, 200)
  assert.deepEqual(await issued.json(), interaction.receipt)
  assert.equal((await app.request("/receipts/issued/0.0.1@1.2")).status, 404)
})
