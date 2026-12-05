import { canonicalJson, type ReviewClaim, sha256 } from "./receipt.ts"

// A review backed by a receipt, as the hackathon server stores it and as
// `verify` recomputes it. Its fingerprint is what goes on the HCS receipts
// topic, so any later edit to the review shows.

export interface ReviewPayment {
  network: string
  tx: string
  payer: string
  pay_to: string
  amount: string
  asset: string
}

export interface ReviewClaimWithNote extends ReviewClaim {
  note?: string
}

// What the reviewer signs and submits.
export interface ReviewSubmission {
  url: string
  task: string
  claim: ReviewClaimWithNote
  payment: ReviewPayment
  // The reviewer's commitment to the response it got, made at review time.
  response_hash: string
  request_hash: string | null
  // The seller's receipt (shared/src/receipt.ts), if the reviewer attaches it.
  receipt: unknown | null
}

export const submissionDigest = (submission: ReviewSubmission) =>
  sha256(canonicalJson(submission))

export const reviewSigningMessage = (submission: ReviewSubmission) =>
  `402reviews review v1\n${submissionDigest(submission)}`

export const revealSigningMessage = (reviewId: string, bodyHash: string) =>
  `402reviews reveal v1\n${reviewId}\n${bodyHash}`

// The public fields the fingerprint covers.
export interface FingerprintFields {
  id: string
  url: string
  task: string
  claim: ReviewClaimWithNote
  tx: string
  payer: string
  reviewer: string
  receipt: string | null
  response_hash: string
  created_at: string
}

export const reviewFingerprint = (fields: FingerprintFields) =>
  sha256(canonicalJson(fields))
