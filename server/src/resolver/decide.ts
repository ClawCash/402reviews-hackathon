import {
  checkBinding,
  checkClaim,
  hashResponse,
  RESPONSE_NOT_ON_RECEIPT,
  type Receipt,
  verifyReceipt,
} from "../../../shared/src/receipt.ts"
import type { Challenge, ReceiptReview } from "../receipts/store.ts"

export interface Decision {
  outcome: "upheld" | "overturned"
  reasons: string[]
}

// Mechanical rules, open so anyone can rerun them:
//
// 1. A seller-signed receipt for the review's payment (attached to the review,
//    or offered by the challenger) is the strongest evidence. Any fact in the
//    review it contradicts overturns the review.
// 2. The reviewer reveals the response privately. It must hash to what the
//    review committed to at review time (and to the signed receipt, if any).
// 3. No reveal before the deadline: the review stops counting.
// 4. Otherwise the review stands.
//
// Returns null while the reveal window is still open and nothing has been
// revealed.
export async function decide(input: {
  review: ReceiptReview
  challenge: Challenge
  reveal: Uint8Array | null
  now: Date
}): Promise<Decision | null> {
  const { review, challenge, reveal, now } = input
  if (!reveal && now < new Date(challenge.deadline)) return null

  const reasons: string[] = []
  const signed = await signedReceiptFor(review, challenge.evidence)

  if (signed) {
    reasons.push(...checkClaim(signed, review.claim))
    if (review.responseHash !== signed.response_hash) {
      reasons.push(RESPONSE_NOT_ON_RECEIPT)
    }
  }

  if (!reveal) {
    reasons.unshift(
      "The reviewer didn't reveal the response before the deadline"
    )
    return { outcome: "overturned", reasons }
  }

  const revealedHash = hashResponse(reveal)
  if (revealedHash !== review.responseHash) {
    reasons.push(
      "The response it revealed isn't the one it described when it posted the review"
    )
  } else if (signed && revealedHash !== signed.response_hash) {
    reasons.push("The response it revealed isn't the one the seller signed for")
  }
  if (
    !signed &&
    review.claim.problems?.includes("paid_no_result") &&
    reveal.byteLength > 0
  ) {
    reasons.push(
      `It says nothing came back, but the response it revealed has ${reveal.byteLength.toLocaleString("en-US")} bytes`
    )
  }

  const unique = [...new Set(reasons)]
  if (unique.length) return { outcome: "overturned", reasons: unique }
  return {
    outcome: "upheld",
    reasons: [
      signed
        ? "The response it revealed matches the seller's signed receipt, and the review fits it"
        : "The response it revealed matches what the review described, and the review fits it",
    ],
  }
}

// The review's own signed receipt, or valid seller-signed evidence bound to
// the review's payment.
async function signedReceiptFor(
  review: ReceiptReview,
  evidence: Receipt | null
): Promise<Receipt | null> {
  if (review.receipt && review.signed === "signed") return review.receipt
  // Evidence counts only if signed by the key the seller announced.
  if (!evidence || !review.sellerKey) return null
  const verdict = await verifyReceipt(evidence, { key: review.sellerKey })
  if (verdict.status !== "signed") return null
  const binding = checkBinding(evidence, {
    url: review.url,
    transaction: review.payment.tx,
    payer: review.payment.payer,
  })
  return binding.length ? null : evidence
}
