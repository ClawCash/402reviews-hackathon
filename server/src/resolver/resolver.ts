import {
  asTopicMessage,
  type MirrorTopicDeps,
  readTopic,
} from "../../../shared/src/hcs.ts"
import { parseReceipt } from "../../../shared/src/receipt.ts"
import type { HcsPublisher, HcsTopics } from "../hedera/hcs.ts"
import type { ReceiptReviewStore } from "../receipts/store.ts"
import { decide } from "./decide.ts"

export interface ResolverDeps {
  store: ReceiptReviewStore
  topics: HcsTopics
  mirror: MirrorTopicDeps
  publisher: HcsPublisher | null
  // 72 hours in the proposal; a few minutes for the demo (REVEAL_WINDOW_SECONDS).
  revealWindowMs: number
  now?: () => Date
  log?: (line: string) => void
}

// Watches the open challenges topic, opens challenges, holds revealed bodies
// in memory only until the decision, then posts the outcome to the same topic.
export function resolver(deps: ResolverDeps) {
  const now = () => deps.now?.() ?? new Date()
  const log = deps.log ?? (() => {})
  // reviewId → revealed body. Never written to disk; dropped after deciding.
  const reveals = new Map<string, Uint8Array>()
  let running: Promise<void> | null = null

  async function readChallenges() {
    const messages = await readTopic(deps.topics.challenges, deps.mirror, {
      afterSequence: deps.store.cursor(),
    })
    for (const m of messages) {
      deps.store.setCursor(m.sequence)
      const message = asTopicMessage(m.message)
      if (message?.t !== "challenge") continue
      const review = deps.store.review(message.review)
      if (!review) {
        log(`challenge #${m.sequence}: unknown review ${message.review}`)
        continue
      }
      if (review.status !== "counted" || deps.store.openChallenge(review.id)) {
        log(
          `challenge #${m.sequence}: ${review.id} is already challenged or not counted`
        )
        continue
      }
      const evidence =
        message.evidence === undefined ? null : parseReceipt(message.evidence)
      const opened = new Date(Number(m.consensusTimestamp.split(".")[0]) * 1000)
      deps.store.addChallenge({
        sequence: m.sequence,
        reviewId: review.id,
        reason: message.reason,
        challenger: m.payer,
        evidence: evidence?.ok ? evidence.receipt : null,
        openedAt: opened.toISOString(),
        deadline: new Date(
          opened.getTime() + deps.revealWindowMs
        ).toISOString(),
        revealed: false,
        resolution: null,
      })
      deps.store.updateReview(review.id, { status: "challenged" })
      log(`challenge #${m.sequence} opened on ${review.id}: ${message.reason}`)
    }
  }

  async function resolveOpen() {
    for (const challenge of deps.store.challenges()) {
      if (challenge.resolution) continue
      const review = deps.store.review(challenge.reviewId)
      if (!review) continue
      const decision = await decide({
        review,
        challenge,
        reveal: reveals.get(review.id) ?? null,
        now: now(),
      })
      if (!decision) continue
      const posted = deps.publisher
        ? await deps.publisher.submit(deps.topics.challenges, {
            t: "resolution",
            v: 1,
            review: review.id,
            challenge: challenge.sequence,
            outcome: decision.outcome,
            reasons: decision.reasons,
          })
        : null
      reveals.delete(review.id)
      deps.store.updateChallenge(challenge.sequence, {
        resolution: { ...decision, at: now().toISOString(), hcs: posted },
      })
      deps.store.updateReview(review.id, {
        status: decision.outcome === "upheld" ? "counted" : "not_counted",
      })
      log(
        `challenge #${challenge.sequence} on ${review.id}: ${decision.outcome}`
      )
    }
  }

  async function tick() {
    // One pass at a time: a reveal can trigger a tick while the timer runs one.
    while (running) await running
    running = (async () => {
      await readChallenges()
      await resolveOpen()
    })()
    try {
      await running
    } finally {
      running = null
    }
  }

  return {
    tick,
    reveal(reviewId: string, body: Uint8Array) {
      reveals.set(reviewId, body)
      const open = deps.store.openChallenge(reviewId)
      if (open) deps.store.updateChallenge(open.sequence, { revealed: true })
    },
    start(intervalMs = 5000) {
      const timer = setInterval(() => {
        tick().catch((error) => log(`resolver: ${(error as Error).message}`))
      }, intervalMs)
      timer.unref()
      return () => clearInterval(timer)
    },
  }
}

export type Resolver = ReturnType<typeof resolver>
