import { randomUUID } from "node:crypto"
import { decodePaymentRequiredHeader } from "@x402/core/http"
import { Hono } from "hono"
import { type Hex, recoverMessageAddress } from "viem"
import { z } from "zod"
import {
  checkPayment,
  type EvidenceDeps,
} from "../../../shared/src/evidence.ts"
import {
  hashscanMessage,
  hashscanTopic,
  type HederaNetwork,
} from "../../../shared/src/hcs.ts"
import { accountIdForAddress } from "../../../shared/src/hedera.ts"
import { HEDERA_TESTNET } from "../../../shared/src/networks.ts"
import {
  checkBinding,
  checkClaim,
  hashResponse,
  parseReceipt,
  RECEIPTS_EXTENSION,
  type Receipt,
  receiptId,
  verifyReceipt,
} from "../../../shared/src/receipt.ts"
import {
  revealSigningMessage,
  reviewFingerprint,
  reviewSigningMessage,
  type ReviewSubmission,
} from "../../../shared/src/receipt-review.ts"
import type { HcsPublisher, HcsTopics, Posted } from "../hedera/hcs.ts"
import type { Resolver } from "../resolver/resolver.ts"
import type { Challenge, ReceiptReview, ReceiptReviewStore } from "./store.ts"

export interface ReceiptRoutesDeps {
  store: ReceiptReviewStore
  network: HederaNetwork
  topics: HcsTopics | null
  publisher: HcsPublisher | null
  resolver: Resolver | null
  // Hedera mirror node: reviewer accounts and the payment check.
  mirror: EvidenceDeps
  // The receipt key a seller announces in its 402 response, or null.
  sellerKeyFor: (url: string) => Promise<string | null>
  now?: () => Date
  // How long a challenge post waits for the mirror node (20 × 1 s).
  mirrorWaits?: number
  mirrorWaitMs?: number
}

const Sha = z.string().regex(/^sha256:[0-9a-f]{64}$/)
const Problem = z.enum([
  "incomplete",
  "wrong_data",
  "malformed",
  "stale",
  "unsupported_input",
  "paid_no_result",
  "slow",
])

const Submission = z.object({
  url: z.url({ protocol: /^https?$/ }),
  task: z.string().regex(/^[a-z0-9][a-z0-9:._-]{0,63}$/),
  claim: z.object({
    result: z.enum(["full", "partial", "none", "not_checked"]),
    problems: z.array(Problem).max(7).optional(),
    note: z.string().trim().max(280).optional(),
    output_hash: Sha.optional(),
    output_status: z.number().int().min(100).max(599).optional(),
    output_bytes: z.number().int().min(0).optional(),
  }),
  payment: z.object({
    network: z.literal(HEDERA_TESTNET.id),
    tx: z.string().regex(/^\d+\.\d+\.\d+@\d+\.\d+$/),
    payer: z.string().regex(/^0\.0\.\d+$/),
    pay_to: z.string().regex(/^0\.0\.\d+$/),
    amount: z.string().regex(/^\d+$/),
    asset: z.string().regex(/^0\.0\.\d+$/),
  }),
  response_hash: Sha,
  request_hash: Sha.nullable(),
  receipt: z.unknown().nullable(),
})

const Signature = z.string().regex(/^0x[0-9a-fA-F]{130}$/)

export function receiptRoutes(deps: ReceiptRoutesDeps) {
  const app = new Hono()
  const now = () => deps.now?.() ?? new Date()
  const links = (posted: Posted | null) =>
    posted
      ? {
          ...posted,
          url: hashscanMessage(deps.network, posted.topicId, posted.sequence),
        }
      : null

  app.get("/topics", (c) =>
    c.json({
      network: deps.network,
      topics: deps.topics
        ? Object.fromEntries(
            Object.entries(deps.topics).map(([name, id]) => [
              name,
              { id, url: hashscanTopic(deps.network, id) },
            ])
          )
        : null,
    })
  )

  app.post("/reviews", async (c) => {
    const parsed = z
      .object({ submission: Submission, signature: Signature })
      .safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json(
        { error: "Invalid review", issues: parsed.error.issues },
        400
      )
    }
    const submission = parsed.data.submission as ReviewSubmission
    const { payment } = parsed.data.submission

    // The reviewer is the account that paid: its key signed the review.
    const reviewer = await recoverMessageAddress({
      message: reviewSigningMessage(submission),
      signature: parsed.data.signature as Hex,
    })
    const account = await accountIdForAddress(reviewer, deps.mirror)
    if (account !== payment.payer) {
      return c.json(
        { error: "The review isn't signed by the account that paid" },
        403
      )
    }
    if (deps.store.reviewByTx(payment.tx)) {
      return c.json({ error: "This payment already has a review" }, 409)
    }
    const evidence = await checkPayment(
      {
        transactionId: payment.tx,
        token: payment.asset,
        from: payment.payer,
        to: payment.pay_to,
        amount: BigInt(payment.amount),
      },
      deps.mirror
    )
    if (evidence.status !== "verified") {
      return c.json({ error: `Payment not verified: ${evidence.reason}` }, 422)
    }

    const sellerKey = await deps.sellerKeyFor(submission.url).catch(() => null)
    let receipt: Receipt | null = null
    let signed: ReceiptReview["signed"] = "unsigned"
    if (submission.receipt !== null) {
      const result = parseReceipt(submission.receipt)
      if (!result.ok)
        return c.json({ error: `Invalid receipt: ${result.reason}` }, 422)
      receipt = result.receipt
      const verdict = await verifyReceipt(receipt, {
        key: sellerKey ?? undefined,
      })
      if (verdict.status === "invalid") {
        return c.json({ error: `Receipt rejected: ${verdict.reason}` }, 422)
      }
      signed = verdict.status === "signed" ? "signed" : "unsigned"
      const problems = [
        ...checkBinding(receipt, {
          url: submission.url,
          transaction: payment.tx,
          payer: payment.payer,
        }),
        ...(receipt.response_hash !== submission.response_hash
          ? ["The review's response hash differs from the receipt"]
          : []),
        ...checkClaim(receipt, submission.claim),
      ]
      if (problems.length) {
        return c.json(
          { error: "The receipt contradicts the review", problems },
          422
        )
      }
    }

    const id = `rr_${randomUUID()}`
    const createdAt = now().toISOString()
    const rid = receipt ? receiptId(receipt) : null
    const fingerprint = reviewFingerprint({
      id,
      url: submission.url,
      task: submission.task,
      claim: submission.claim,
      tx: payment.tx,
      payer: payment.payer,
      reviewer,
      receipt: rid,
      response_hash: submission.response_hash,
      created_at: createdAt,
    })
    const review: ReceiptReview = {
      id,
      url: submission.url,
      task: submission.task,
      claim: submission.claim,
      payment,
      reviewer,
      receipt,
      signed,
      sellerKey,
      responseHash: submission.response_hash,
      requestHash: submission.request_hash,
      createdAt,
      fingerprint,
      hcs: null,
      status: "counted",
    }
    deps.store.addReview(review)
    if (deps.publisher && deps.topics) {
      const hcs = await deps.publisher.submit(deps.topics.receipts, {
        t: "review",
        v: 1,
        id,
        fp: fingerprint,
        receipt: rid,
        signed,
        response_hash: submission.response_hash,
        tx: payment.tx,
      })
      deps.store.updateReview(id, { hcs })
    }
    return c.json(await audit(deps.store.review(id) as ReceiptReview), 201)
  })

  app.get("/reviews", (c) =>
    c.json({
      reviews: deps.store.reviews().map((r) => ({
        id: r.id,
        url: r.url,
        task: r.task,
        result: r.claim.result,
        problems: r.claim.problems ?? [],
        signed: r.signed,
        status: r.status,
        created_at: r.createdAt,
        hcs: links(r.hcs),
      })),
    })
  )

  app.get("/reviews/:id", async (c) => {
    const review = deps.store.review(c.req.param("id"))
    if (!review) return c.json({ error: "No such review" }, 404)
    return c.json(await audit(review))
  })

  // For challengers without a Hedera account: we post to the open topic on
  // their behalf. Anyone can also post there directly.
  app.post("/challenges", async (c) => {
    const parsed = z
      .object({
        review: z.string().regex(/^rr_[0-9a-f-]{36}$/),
        reason: z.string().trim().min(3).max(500),
        evidence: z.unknown().optional(),
      })
      .safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json(
        { error: "Invalid challenge", issues: parsed.error.issues },
        400
      )
    }
    if (!deps.store.review(parsed.data.review)) {
      return c.json({ error: "No such review" }, 404)
    }
    if (!deps.publisher || !deps.topics) {
      return c.json({ error: "HCS isn't configured on this server" }, 503)
    }
    const posted = await deps.publisher.submit(deps.topics.challenges, {
      t: "challenge",
      v: 1,
      review: parsed.data.review,
      reason: parsed.data.reason,
      ...(parsed.data.evidence === undefined
        ? {}
        : { evidence: parsed.data.evidence }),
    })
    // The mirror node shows a message a few seconds after consensus. Answer
    // once the resolver has opened the challenge, so the reviewer can reveal
    // straight away.
    const opened = () =>
      deps.store.challenges().some((ch) => ch.sequence === posted.sequence)
    for (let i = 0; deps.resolver && i < (deps.mirrorWaits ?? 20); i++) {
      await deps.resolver.tick().catch(() => {})
      if (opened()) break
      await new Promise((resolve) =>
        setTimeout(resolve, deps.mirrorWaitMs ?? 1000)
      )
    }
    return c.json({ hcs: links(posted), opened: opened() }, 201)
  })

  // Open challenges, for the reviewer's CLI to reveal automatically.
  app.get("/challenges", (c) => {
    const reviewer = c.req.query("reviewer")?.toLowerCase()
    const open = c.req.query("open") === "1"
    const list = deps.store
      .challenges()
      .filter((ch) => !open || !ch.resolution)
      .map((ch) => ({ ch, review: deps.store.review(ch.reviewId) }))
      .filter(
        ({ review }) => !reviewer || review?.reviewer.toLowerCase() === reviewer
      )
      .map(({ ch, review }) => ({
        ...challengeView(ch),
        review: review?.id,
        tx: review?.payment.tx,
      }))
    return c.json({ challenges: list })
  })

  app.post("/reviews/:id/reveal", async (c) => {
    const review = deps.store.review(c.req.param("id"))
    if (!review) return c.json({ error: "No such review" }, 404)
    const parsed = z
      .object({ body: z.string().max(2_000_000), signature: Signature })
      .safeParse(await c.req.json().catch(() => null))
    if (!parsed.success)
      return c.json({ error: "Send {body: <base64>, signature}" }, 400)
    if (!deps.store.openChallenge(review.id)) {
      return c.json({ error: "There's no open challenge on this review" }, 409)
    }
    const body = new Uint8Array(Buffer.from(parsed.data.body, "base64"))
    const signer = await recoverMessageAddress({
      message: revealSigningMessage(review.id, hashResponse(body)),
      signature: parsed.data.signature as Hex,
    })
    if (signer.toLowerCase() !== review.reviewer.toLowerCase()) {
      return c.json({ error: "Only the reviewer can reveal" }, 403)
    }
    deps.resolver?.reveal(review.id, body)
    await deps.resolver?.tick()
    return c.json(await audit(deps.store.review(review.id) as ReceiptReview))
  })

  function challengeView(ch: Challenge) {
    return {
      sequence: ch.sequence,
      url: deps.topics
        ? hashscanMessage(deps.network, deps.topics.challenges, ch.sequence)
        : null,
      reason: ch.reason,
      challenger: ch.challenger,
      evidence: ch.evidence ? { receipt: receiptId(ch.evidence) } : null,
      opened_at: ch.openedAt,
      deadline: ch.deadline,
      revealed: ch.revealed,
      resolution: ch.resolution
        ? { ...ch.resolution, hcs: links(ch.resolution.hcs) }
        : null,
    }
  }

  async function audit(review: ReceiptReview) {
    return {
      id: review.id,
      url: review.url,
      task: review.task,
      claim: review.claim,
      payment: {
        ...review.payment,
        url: HEDERA_TESTNET.transactionUrl(review.payment.tx),
      },
      reviewer: review.reviewer,
      created_at: review.createdAt,
      status: review.status,
      signed: review.signed,
      seller_key: review.sellerKey,
      response_hash: review.responseHash,
      request_hash: review.requestHash,
      receipt: review.receipt,
      receipt_id: review.receipt ? receiptId(review.receipt) : null,
      receipt_check: review.receipt
        ? await verifyReceipt(review.receipt, {
            key: review.sellerKey ?? undefined,
          })
        : { status: "unsigned" },
      fingerprint: review.fingerprint,
      hcs: links(review.hcs),
      challenges: deps.store.challenges(review.id).map(challengeView),
    }
  }

  return app
}

// Reads the receipt key a seller announces in its 402 response.
export function sellerKeyLookup(fetchImpl: typeof fetch, ttlMs = 10 * 60_000) {
  const cache = new Map<string, { at: number; key: string | null }>()
  return async (url: string) => {
    const hit = cache.get(url)
    if (hit && Date.now() - hit.at < ttlMs) return hit.key
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    })
    let key: string | null = null
    const header = res.headers.get("PAYMENT-REQUIRED")
    if (res.status === 402 && header) {
      const announced = decodePaymentRequiredHeader(header).extensions?.[
        RECEIPTS_EXTENSION
      ] as { key?: unknown } | undefined
      if (typeof announced?.key === "string") key = announced.key
    }
    cache.set(url, { at: Date.now(), key })
    return key
  }
}
