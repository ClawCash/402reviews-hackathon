import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import type { Posted } from "../hedera/hcs.ts"
import type { Receipt } from "../../../shared/src/receipt.ts"
import type {
  ReviewClaimWithNote,
  ReviewPayment,
} from "../../../shared/src/receipt-review.ts"

export interface ReceiptReview {
  id: string
  url: string
  task: string
  claim: ReviewClaimWithNote
  payment: ReviewPayment
  reviewer: string
  receipt: Receipt | null
  signed: "signed" | "unsigned"
  sellerKey: string | null
  responseHash: string
  requestHash: string | null
  createdAt: string
  fingerprint: string
  hcs: Posted | null
  status: "counted" | "challenged" | "not_counted"
}

export interface Resolution {
  outcome: "upheld" | "overturned"
  reasons: string[]
  at: string
  hcs: Posted | null
}

export interface Challenge {
  // Sequence number of the challenge message on the challenges topic.
  sequence: number
  reviewId: string
  reason: string
  challenger: string
  evidence: Receipt | null
  openedAt: string
  deadline: string
  revealed: boolean
  resolution: Resolution | null
}

interface State {
  reviews: ReceiptReview[]
  challenges: Challenge[]
  // Last challenges-topic sequence number the resolver has read.
  cursor: number
}

// The hackathon deployment's own small store: in memory, optionally saved to
// a JSON file (RECEIPTS_STORE_FILE) so a restart keeps the demo's state. The
// public record is HCS; this is only the working copy.
export function receiptReviewStore(file?: string) {
  const state: State =
    file && existsSync(file)
      ? JSON.parse(readFileSync(file, "utf8"))
      : { reviews: [], challenges: [], cursor: 0 }
  const save = () => {
    if (!file) return
    writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2))
    renameSync(`${file}.tmp`, file)
  }
  return {
    addReview(review: ReceiptReview) {
      state.reviews.push(review)
      save()
    },
    review: (id: string) => state.reviews.find((r) => r.id === id) ?? null,
    reviews: () => [...state.reviews],
    reviewByTx: (tx: string) =>
      state.reviews.find((r) => r.payment.tx === tx) ?? null,
    updateReview(id: string, patch: Partial<ReceiptReview>) {
      const review = state.reviews.find((r) => r.id === id)
      if (review) Object.assign(review, patch)
      save()
    },
    addChallenge(challenge: Challenge) {
      state.challenges.push(challenge)
      save()
    },
    challenges: (reviewId?: string) =>
      state.challenges.filter((c) => !reviewId || c.reviewId === reviewId),
    openChallenge: (reviewId: string) =>
      state.challenges.find(
        (c) => c.reviewId === reviewId && c.resolution === null
      ) ?? null,
    updateChallenge(sequence: number, patch: Partial<Challenge>) {
      const challenge = state.challenges.find((c) => c.sequence === sequence)
      if (challenge) Object.assign(challenge, patch)
      save()
    },
    cursor: () => state.cursor,
    setCursor(sequence: number) {
      state.cursor = sequence
      save()
    },
  }
}

export type ReceiptReviewStore = ReturnType<typeof receiptReviewStore>
