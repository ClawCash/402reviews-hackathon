import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
} from "@x402/core/http"
import type { PaymentPayload } from "@x402/core/types"
import { inspectHederaTransaction } from "@x402/hedera"
import type { MiddlewareHandler } from "hono"
import {
  encodeReceiptHeader,
  hashRequest,
  hashResponse,
  RECEIPT_HEADER,
  RECEIPTS_EXTENSION,
  type Receipt,
  type ReceiptSigner,
  resourceOf,
  signReceipt,
} from "../../../shared/src/receipt.ts"

export interface ReceiptsOptions {
  // The seller's receipt key: never the payout key.
  key: ReceiptSigner
  // HCS topic where the payout wallet authorizes receipt keys (later).
  keysTopic?: string
  // Called with every receipt issued, so the seller can keep its own log and
  // answer challenges with it.
  onReceipt?: (receipt: Receipt) => void | Promise<void>
  now?: () => Date
}

export interface ReceiptsAnnouncement {
  key: string
  keys_topic?: string
}

// x402 seller extension. Mount it right before the paywall:
//
//   app.use(receipts({ key }))
//   app.use(paymentMiddleware(routes, server))
//
// It announces the receipt key in every 402 response and, after a payment
// settles, signs a receipt over the payment, the request and the exact
// response body, returned in the PAYMENT-RECEIPT header.
export function receipts(options: ReceiptsOptions): MiddlewareHandler {
  const announcement: ReceiptsAnnouncement = {
    key: options.key.address,
    ...(options.keysTopic ? { keys_topic: options.keysTopic } : {}),
  }
  return async (c, next) => {
    const method = c.req.method.toUpperCase()
    // Hono caches the body, so the handler can still read it.
    const requestBody =
      method === "GET" || method === "HEAD"
        ? null
        : new Uint8Array(await c.req.arrayBuffer())

    await next()

    const res = c.res
    if (res.status === 402) {
      const header = res.headers.get("PAYMENT-REQUIRED")
      if (!header) return
      const required = decodePaymentRequiredHeader(header)
      required.extensions = {
        ...required.extensions,
        [RECEIPTS_EXTENSION]: announcement,
      }
      res.headers.set("PAYMENT-REQUIRED", encodePaymentRequiredHeader(required))
      return
    }

    const settlementHeader = res.headers.get("PAYMENT-RESPONSE")
    if (!settlementHeader) return
    const settlement = decodePaymentResponseHeader(settlementHeader)
    if (!settlement.success || !settlement.transaction) return
    const paymentHeader =
      c.req.header("PAYMENT-SIGNATURE") ?? c.req.header("X-PAYMENT")
    if (!paymentHeader) return
    const payload = decodePaymentSignatureHeader(paymentHeader)
    const accepted = payload.accepted

    // The public URL the buyer paid for, with this call's query string.
    const called = new URL(c.req.url)
    const url = new URL(payload.resource?.url ?? c.req.url)
    url.search = called.search

    const body = new Uint8Array(await res.clone().arrayBuffer())
    const receipt = await signReceipt(
      {
        resource: resourceOf(method, url.toString()),
        payment: {
          network: settlement.network,
          tx: settlement.transaction,
          payer: settlement.payer || payerOf(payload) || "unknown",
          pay_to: accepted.payTo,
          amount: settlement.amount ?? accepted.amount,
          asset: accepted.asset,
        },
        request_hash: hashRequest({
          method,
          url: url.toString(),
          body: requestBody,
        }),
        response_hash: hashResponse(body),
        status: res.status,
        bytes: body.byteLength,
        issued_at: (options.now?.() ?? new Date()).toISOString(),
      },
      options.key
    )
    const signed = new Response(body, res)
    signed.headers.set(RECEIPT_HEADER, encodeReceiptHeader(receipt))
    signed.headers.append("Access-Control-Expose-Headers", RECEIPT_HEADER)
    c.res = undefined
    c.res = signed
    await options.onReceipt?.(receipt)
  }
}

// Hedera payments carry the payer's signed transfer; the account whose
// balance of the paid asset goes down is the payer.
function payerOf(payload: PaymentPayload): string | null {
  const transaction = payload.payload?.transaction
  if (typeof transaction !== "string") return null
  try {
    const transfers =
      inspectHederaTransaction(transaction).tokenTransfers[
        payload.accepted.asset
      ] ?? []
    return transfers.find((t) => BigInt(t.amount) < 0n)?.accountId ?? null
  } catch {
    return null
  }
}

// The seller's own record of receipts it issued, by payment. A seller answers
// a "nothing was returned" review by producing the receipt it signed.
export function memoryReceiptLog() {
  const byTx = new Map<string, Receipt>()
  return {
    add: (receipt: Receipt) => {
      byTx.set(receipt.payment.tx, receipt)
    },
    get: (tx: string) => byTx.get(tx) ?? null,
    all: () => [...byTx.values()],
  }
}

export type ReceiptLog = ReturnType<typeof memoryReceiptLog>
