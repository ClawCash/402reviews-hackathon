import assert from "node:assert/strict"
import { test } from "node:test"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import {
  canonicalJson,
  checkBinding,
  checkClaim,
  checkReveal,
  decodeReceiptHeader,
  encodeReceiptHeader,
  hashRequest,
  hashResponse,
  parseReceipt,
  receiptId,
  resourceOf,
  signReceipt,
  unsignedReceipt,
  verifyReceipt,
} from "../shared/src/receipt.ts"

const sellerKey = privateKeyToAccount(generatePrivateKey())
const URL_ = "https://api.seller.test/v1/scrape?q=hello"
const BODY = JSON.stringify({ title: "Hello", items: [1, 2, 3] })

const fields = () => ({
  resource: resourceOf("get", URL_),
  payment: {
    network: "hedera:testnet",
    tx: "0.0.5001@1731000000.000000001",
    payer: "0.0.5001",
    pay_to: "0.0.5002",
    amount: "10000",
    asset: "0.0.429274",
  },
  request_hash: hashRequest({ method: "GET", url: URL_ }),
  response_hash: hashResponse(BODY),
  status: 200,
  bytes: Buffer.byteLength(BODY),
  issued_at: "2026-12-05T10:00:00.000Z",
})

test("canonical JSON sorts keys and drops undefined", () => {
  assert.equal(
    canonicalJson({ b: 1, a: { d: undefined, c: [2, { z: 1, y: 2 }] } }),
    '{"a":{"c":[2,{"y":2,"z":1}]},"b":1}'
  )
})

test("hashes are stable and sensitive to the request", () => {
  assert.equal(
    hashResponse("abc"),
    hashResponse(new TextEncoder().encode("abc"))
  )
  assert.match(hashResponse("abc"), /^sha256:[0-9a-f]{64}$/)
  const get = hashRequest({ method: "get", url: URL_ })
  assert.equal(get, hashRequest({ method: "GET", url: URL_ }))
  assert.notEqual(get, hashRequest({ method: "GET", url: `${URL_}x` }))
  assert.notEqual(
    hashRequest({ method: "POST", url: URL_, body: "{}" }),
    hashRequest({ method: "POST", url: URL_, body: "{ }" })
  )
})

test("resource drops the query string", () => {
  assert.equal(resourceOf("get", URL_), "GET https://api.seller.test/v1/scrape")
})

test("a signed receipt verifies against the announced key", async () => {
  const receipt = await signReceipt(fields(), sellerKey)
  assert.equal(receipt.signer, sellerKey.address)
  assert.deepEqual(await verifyReceipt(receipt, { key: sellerKey.address }), {
    status: "signed",
    signer: sellerKey.address,
  })
  // Key comparison ignores address case.
  const lower = await verifyReceipt(receipt, {
    key: sellerKey.address.toLowerCase(),
  })
  assert.equal(lower.status, "signed")
})

test("any edit to a signed receipt breaks the signature", async () => {
  const receipt = await signReceipt(fields(), sellerKey)
  for (const edit of [
    { status: 500 },
    { bytes: 0 },
    { response_hash: hashResponse("") },
    { payment: { ...receipt.payment, tx: "0.0.5001@1731000000.000000002" } },
  ]) {
    const verdict = await verifyReceipt({ ...receipt, ...edit })
    assert.equal(verdict.status, "invalid", JSON.stringify(edit))
  }
})

test("a receipt signed by another key is rejected", async () => {
  const other = privateKeyToAccount(generatePrivateKey())
  const receipt = await signReceipt(fields(), other)
  assert.equal((await verifyReceipt(receipt)).status, "signed")
  assert.deepEqual(await verifyReceipt(receipt, { key: sellerKey.address }), {
    status: "invalid",
    reason: "Signed by a key the seller didn't announce",
  })
  // Swapping in the seller's address as signer doesn't help.
  const forged = { ...receipt, signer: sellerKey.address }
  assert.equal(
    (await verifyReceipt(forged, { key: sellerKey.address })).status,
    "invalid"
  )
})

test("unsigned receipts are marked, and refused when the seller signs", async () => {
  const receipt = unsignedReceipt(fields())
  assert.deepEqual(await verifyReceipt(receipt), { status: "unsigned" })
  assert.equal(
    (await verifyReceipt(receipt, { key: sellerKey.address })).status,
    "invalid"
  )
  const half = { ...receipt, signer: sellerKey.address }
  assert.equal((await verifyReceipt(half)).status, "invalid")
})

test("receipt ID ignores the signature and covers the signer", async () => {
  const receipt = await signReceipt(fields(), sellerKey)
  const { sig, ...withoutSig } = receipt
  assert.equal(receiptId(receipt), receiptId(withoutSig))
  assert.notEqual(receiptId(receipt), receiptId(unsignedReceipt(fields())))
})

test("header round trip keeps the receipt valid", async () => {
  const receipt = await signReceipt(fields(), sellerKey)
  const decoded = decodeReceiptHeader(encodeReceiptHeader(receipt))
  assert.equal(decoded.ok, true)
  assert.deepEqual(decoded.receipt, receipt)
  assert.equal(
    (await verifyReceipt(decoded.receipt, { key: sellerKey.address })).status,
    "signed"
  )
  assert.equal(decodeReceiptHeader("not base64 json").ok, false)
})

test("parseReceipt rejects malformed receipts", async () => {
  const good = await signReceipt(fields(), sellerKey)
  const cases = [
    [null, /object/],
    [{ ...good, v: 2 }, /version/],
    [{ ...good, resource: "https://x" }, /resource/],
    [{ ...good, payment: { ...good.payment, amount: "1.5" } }, /amount/],
    [{ ...good, payment: { ...good.payment, tx: "" } }, /payment.tx/],
    [{ ...good, response_hash: "sha256:xyz" }, /response_hash/],
    [{ ...good, status: 99 }, /status/],
    [{ ...good, bytes: -1 }, /bytes/],
    [{ ...good, issued_at: "yesterday" }, /issued_at/],
    [{ ...good, sig: "0x12" }, /sig/],
    [{ ...good, signer: "0.0.5002" }, /signer/],
    [{ ...good, extra: 1 }, /Unknown receipt field extra/],
  ]
  for (const [input, reason] of cases) {
    const parsed = parseReceipt(input)
    assert.equal(parsed.ok, false, JSON.stringify(input))
    assert.match(parsed.reason, reason)
  }
  assert.deepEqual(parseReceipt(JSON.parse(JSON.stringify(good))), {
    ok: true,
    receipt: good,
  })
})

test("a revealed body must match the hash and length", async () => {
  const receipt = await signReceipt(fields(), sellerKey)
  assert.deepEqual(checkReveal(receipt, BODY), { ok: true })
  assert.equal(checkReveal(receipt, BODY.replace("Hello", "Hellp")).ok, false)
  assert.equal(checkReveal(receipt, "").ok, false)
})

test("binding checks endpoint, payment and payer", async () => {
  const receipt = await signReceipt(fields(), sellerKey)
  assert.deepEqual(
    checkBinding(receipt, {
      url: "https://api.seller.test/v1/scrape",
      transaction: "0.0.5001-1731000000-000000001",
      payer: "0.0.5001",
    }),
    []
  )
  assert.deepEqual(
    checkBinding(receipt, {
      url: "https://api.seller.test/v1/other",
      transaction: "0.0.5001@1731000000.000000009",
      payer: "0.0.6666",
    }),
    [
      "Receipt is for a different endpoint",
      "Receipt is for a different payment",
      "Receipt's payer isn't the reviewer",
    ]
  )
})

test("a 'charged, nothing returned' claim fails against a signed 200", async () => {
  const receipt = await signReceipt(fields(), sellerKey)
  const problems = checkClaim(receipt, {
    result: "none",
    problems: ["paid_no_result"],
  })
  assert.equal(problems.length, 1)
  assert.match(problems[0], /nothing was returned.*HTTP 200/)
  // A negative opinion about a delivered response is not a contradiction.
  assert.deepEqual(
    checkClaim(receipt, { result: "none", problems: ["wrong_data"] }),
    []
  )
})

test("claims are checked against the receipt's facts", async () => {
  const ok = await signReceipt(fields(), sellerKey)
  assert.deepEqual(
    checkClaim(ok, {
      result: "full",
      output_hash: ok.response_hash.toUpperCase().replace("SHA256", "sha256"),
      output_status: 200,
      output_bytes: ok.bytes,
    }),
    []
  )
  assert.equal(
    checkClaim(ok, { output_status: 500, output_bytes: 0 }).length,
    2
  )
  const failed = await signReceipt(
    { ...fields(), status: 502, bytes: 0, response_hash: hashResponse("") },
    sellerKey
  )
  assert.deepEqual(checkClaim(failed, { problems: ["paid_no_result"] }), [])
  assert.match(checkClaim(failed, { result: "partial" })[0], /failed or empty/)
})
