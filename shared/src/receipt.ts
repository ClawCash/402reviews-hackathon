import { createHash } from "node:crypto"
import type { Address, Hex } from "viem"
import { recoverMessageAddress } from "viem"

// A receipt for one paid API call: which payment bought it, a fingerprint of
// the request and of the response, and, when the seller opts in, the seller's
// signature binding them together. This file is the contract between the
// seller SDK, the reviewer helper, the server, the HCS publisher and the
// resolver, so its hashing and signing rules must not drift.

export const RECEIPT_VERSION = 1
// Response header the seller returns the receipt in (base64url JSON).
export const RECEIPT_HEADER = "PAYMENT-RECEIPT"
// Key in the 402 response's `extensions` where a seller announces signing:
// `extensions.receipts = { key: "0x…" }`.
export const RECEIPTS_EXTENSION = "receipts"

export type Sha256 = `sha256:${string}`

export interface ReceiptPayment {
  // CAIP-2 style network, e.g. "hedera:testnet" or "eip155:8453".
  network: string
  // The payment's transaction ID (Hedera "0.0.x@seconds.nanos" or an EVM
  // hash). Ties the receipt to one payment so it can't be reused.
  tx: string
  payer: string
  pay_to: string
  // Smallest units of the asset, as a decimal string.
  amount: string
  asset?: string
}

export interface ReceiptFields {
  // "METHOD https://host/path": the endpoint, without query string.
  resource: string
  payment: ReceiptPayment
  request_hash: Sha256
  response_hash: Sha256
  status: number
  bytes: number
  issued_at: string
}

export interface Receipt extends ReceiptFields {
  v: typeof RECEIPT_VERSION
  // Both present on a signed receipt, both absent on an unsigned one.
  signer?: Address
  sig?: Hex
}

export interface ReceiptSigner {
  address: Address
  signMessage: (args: { message: string }) => Promise<Hex>
}

// ---------- hashing ----------

const SHA256 = /^sha256:[0-9a-f]{64}$/

// Sorted keys, undefined dropped, no whitespace. Every party hashes this form.
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonical(value))
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>
    return Object.fromEntries(
      Object.keys(object)
        .filter((key) => object[key] !== undefined)
        .sort()
        .map((key) => [key, canonical(object[key])])
    )
  }
  return value
}

type Body = string | Uint8Array

const bytesOf = (body: Body) =>
  typeof body === "string" ? new TextEncoder().encode(body) : body

export function sha256(data: Body): Sha256 {
  return `sha256:${createHash("sha256").update(bytesOf(data)).digest("hex")}`
}

// The response body exactly as it came over the wire.
export const hashResponse = (body: Body) => sha256(body)

export const byteLength = (body: Body) => bytesOf(body).byteLength

// Method, full URL (query included) and body. Headers are left out: the
// payment header differs on every call and carries nothing about the input.
export function hashRequest(request: {
  method: string
  url: string
  body?: Body | null
}): Sha256 {
  return sha256(
    canonicalJson({
      method: request.method.toUpperCase(),
      url: new URL(request.url).toString(),
      body: request.body == null ? null : sha256(request.body),
    })
  )
}

export function resourceOf(method: string, url: string) {
  const parsed = new URL(url)
  return `${method.toUpperCase()} ${parsed.origin}${parsed.pathname}`
}

// ---------- signing ----------

function unsignedPart(receipt: Receipt) {
  const { sig: _sig, ...rest } = receipt
  return rest
}

// Content address of a receipt (signature excluded). This is what goes on HCS
// and what the signature covers.
export const receiptId = (receipt: Receipt) =>
  sha256(canonicalJson(unsignedPart(receipt)))

// Domain-separated so a receipt key can't be tricked into signing anything
// else that verifies as a receipt.
export const signingMessage = (receipt: Receipt) =>
  `402reviews receipt v${RECEIPT_VERSION}\n${receiptId(receipt)}`

export function unsignedReceipt(fields: ReceiptFields): Receipt {
  return { v: RECEIPT_VERSION, ...fields }
}

export async function signReceipt(
  fields: ReceiptFields,
  signer: ReceiptSigner
): Promise<Receipt> {
  const receipt: Receipt = {
    v: RECEIPT_VERSION,
    ...fields,
    signer: signer.address,
  }
  const sig = await signer.signMessage({ message: signingMessage(receipt) })
  return { ...receipt, sig }
}

export type ReceiptVerdict =
  | { status: "signed"; signer: Address }
  | { status: "unsigned" }
  | { status: "invalid"; reason: string }

// `key` is the receipt key the seller announced (its 402 extension, later the
// HCS keys topic). Without it, this only proves the receipt is self-consistent.
export async function verifyReceipt(
  receipt: Receipt,
  options: { key?: string } = {}
): Promise<ReceiptVerdict> {
  if (!receipt.sig && !receipt.signer) {
    return options.key
      ? {
          status: "invalid",
          reason: "The seller signs receipts, but this one is unsigned",
        }
      : { status: "unsigned" }
  }
  if (!receipt.sig || !receipt.signer) {
    return {
      status: "invalid",
      reason: "Receipt has a signer or a signature, not both",
    }
  }
  let recovered: Address
  try {
    recovered = await recoverMessageAddress({
      message: signingMessage(receipt),
      signature: receipt.sig,
    })
  } catch {
    return { status: "invalid", reason: "Signature is malformed" }
  }
  if (!sameAddress(recovered, receipt.signer)) {
    return { status: "invalid", reason: "Signature doesn't match the receipt" }
  }
  if (options.key && !sameAddress(recovered, options.key)) {
    return {
      status: "invalid",
      reason: "Signed by a key the seller didn't announce",
    }
  }
  return { status: "signed", signer: receipt.signer }
}

const sameAddress = (a: string, b: string) =>
  a.toLowerCase() === b.toLowerCase()

// ---------- parsing and transport ----------

export type Parsed =
  { ok: true; receipt: Receipt } | { ok: false; reason: string }

// Validates an untrusted receipt (from a header, a review or an HCS message).
export function parseReceipt(input: unknown): Parsed {
  const fail = (reason: string): Parsed => ({ ok: false, reason })
  if (!input || typeof input !== "object")
    return fail("Receipt must be an object")
  const r = input as Record<string, unknown>
  if (r.v !== RECEIPT_VERSION)
    return fail(`Unsupported receipt version ${String(r.v)}`)
  if (
    typeof r.resource !== "string" ||
    !/^[A-Z]+ https?:\/\/\S+$/.test(r.resource)
  ) {
    return fail('resource must be "METHOD https://…"')
  }
  const p = r.payment as Record<string, unknown> | undefined
  if (!p || typeof p !== "object") return fail("payment is missing")
  for (const key of ["network", "tx", "payer", "pay_to"] as const) {
    if (typeof p[key] !== "string" || !p[key])
      return fail(`payment.${key} is missing`)
  }
  if (typeof p.amount !== "string" || !/^\d+$/.test(p.amount)) {
    return fail("payment.amount must be a whole number string")
  }
  if (p.asset !== undefined && typeof p.asset !== "string")
    return fail("payment.asset must be a string")
  for (const key of ["request_hash", "response_hash"] as const) {
    if (typeof r[key] !== "string" || !SHA256.test(r[key]))
      return fail(`${key} must be sha256:<64 hex>`)
  }
  if (
    !Number.isInteger(r.status) ||
    (r.status as number) < 100 ||
    (r.status as number) > 599
  ) {
    return fail("status must be an HTTP status")
  }
  if (!Number.isInteger(r.bytes) || (r.bytes as number) < 0)
    return fail("bytes must be a whole number")
  if (
    typeof r.issued_at !== "string" ||
    Number.isNaN(Date.parse(r.issued_at))
  ) {
    return fail("issued_at must be an ISO time")
  }
  if (
    r.signer !== undefined &&
    (typeof r.signer !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(r.signer))
  ) {
    return fail("signer must be an address")
  }
  if (
    r.sig !== undefined &&
    (typeof r.sig !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(r.sig))
  ) {
    return fail("sig must be a 65-byte hex signature")
  }
  const known = new Set([
    "v",
    "resource",
    "payment",
    "request_hash",
    "response_hash",
    "status",
    "bytes",
    "issued_at",
    "signer",
    "sig",
  ])
  const extra = Object.keys(r).find((key) => !known.has(key))
  if (extra) return fail(`Unknown receipt field ${extra}`)
  const payment: ReceiptPayment = {
    network: p.network as string,
    tx: p.tx as string,
    payer: p.payer as string,
    pay_to: p.pay_to as string,
    amount: p.amount,
    ...(p.asset === undefined ? {} : { asset: p.asset }),
  }
  return {
    ok: true,
    receipt: {
      v: RECEIPT_VERSION,
      resource: r.resource,
      payment,
      request_hash: r.request_hash as Sha256,
      response_hash: r.response_hash as Sha256,
      status: r.status as number,
      bytes: r.bytes as number,
      issued_at: r.issued_at,
      ...(r.signer === undefined ? {} : { signer: r.signer as Address }),
      ...(r.sig === undefined ? {} : { sig: r.sig as Hex }),
    },
  }
}

export const encodeReceiptHeader = (receipt: Receipt) =>
  Buffer.from(JSON.stringify(receipt)).toString("base64url")

export function decodeReceiptHeader(value: string): Parsed {
  try {
    return parseReceipt(
      JSON.parse(Buffer.from(value, "base64url").toString("utf8"))
    )
  } catch {
    return { ok: false, reason: "Receipt header isn't base64url JSON" }
  }
}

// ---------- checks used by the server and the resolver ----------

// A revealed body matches the receipt only if it hashes to the same value.
export function checkReveal(
  receipt: Receipt,
  body: Body
): { ok: true } | { ok: false; reason: string } {
  if (hashResponse(body) !== receipt.response_hash) {
    return {
      ok: false,
      reason: "Revealed body doesn't match the receipt's response hash",
    }
  }
  if (byteLength(body) !== receipt.bytes) {
    return {
      ok: false,
      reason: "Revealed body length doesn't match the receipt",
    }
  }
  return { ok: true }
}

// The receipt belongs to this review: same endpoint, same payment.
export function checkBinding(
  receipt: Receipt,
  review: { url: string; transaction?: string; payer?: string }
): string[] {
  const problems: string[] = []
  const [, endpoint] = receipt.resource.split(" ")
  const reviewed = new URL(review.url)
  if (endpoint !== `${reviewed.origin}${reviewed.pathname}`) {
    problems.push("Receipt is for a different endpoint")
  }
  if (
    review.transaction &&
    normalizeTx(review.transaction) !== normalizeTx(receipt.payment.tx)
  ) {
    problems.push("Receipt is for a different payment")
  }
  if (review.payer && !sameAddress(review.payer, receipt.payment.payer)) {
    problems.push("Receipt's payer isn't the reviewer")
  }
  return problems
}

// Hedera IDs come as "0.0.x@s.n" or the mirror node's "0.0.x-s-n".
function normalizeTx(tx: string) {
  const hedera = /^(\d+\.\d+\.\d+)[@-](\d+)[.-](\d+)$/.exec(tx.trim())
  return hedera
    ? `${hedera[1]}-${hedera[2]}-${hedera[3]}`
    : tx.trim().toLowerCase()
}

export interface ReviewClaim {
  result?: "full" | "partial" | "none" | "not_checked"
  problems?: string[]
  output_hash?: string
  output_status?: number
  output_bytes?: number
}

// Facts in the review that the receipt contradicts. Empty means the claim
// fits; opinions ("wrong_data", "stale") are left to a human.
export function checkClaim(receipt: Receipt, claim: ReviewClaim): string[] {
  const problems: string[] = []
  const worked = receipt.status >= 200 && receipt.status < 300
  const delivered = worked && receipt.bytes > 0
  // The headline contradictions first, then the individual facts.
  if (delivered && claim.problems?.includes("paid_no_result")) {
    problems.push(
      `It says nothing came back, but the seller's receipt shows HTTP ${receipt.status} with ${count(receipt.bytes)} bytes`
    )
  }
  if (!delivered && (claim.result === "full" || claim.result === "partial")) {
    problems.push(
      "It claims a result, but the seller's receipt shows a failed or empty response"
    )
  }
  if (
    claim.output_bytes !== undefined &&
    claim.output_bytes !== receipt.bytes
  ) {
    problems.push(
      `It says ${count(claim.output_bytes)} bytes came back; the receipt says ${count(receipt.bytes)}`
    )
  }
  if (
    claim.output_status !== undefined &&
    claim.output_status !== receipt.status
  ) {
    problems.push(
      `It says HTTP ${claim.output_status}; the receipt says HTTP ${receipt.status}`
    )
  }
  if (
    claim.output_hash &&
    claim.output_hash.toLowerCase() !== receipt.response_hash
  ) {
    problems.push(RESPONSE_NOT_ON_RECEIPT)
  }
  return problems
}

export const RESPONSE_NOT_ON_RECEIPT =
  "The response it describes isn't the one on the receipt"

const count = (n: number) => n.toLocaleString("en-US")
