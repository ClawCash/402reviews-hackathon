import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { PaymentEvidence } from "../../shared/src/evidence.ts"
import type { Receipt, ReceiptVerdict } from "../../shared/src/receipt.ts"
import type { SignedFeedback } from "./reputation.ts"

// One paid (or attempted) call, recorded by `reviews pay` and reviewed later
// with `reviews submit <id>`. Everything here was measured by the CLI, never
// supplied by the agent.
export interface Interaction {
  id: string
  agent: { name: string; address: string; accountId: string }
  request: {
    endpoint: string
    method: string
    bodySha256: string | null
  }
  startedAt: string
  price: {
    network: string
    asset: string
    amount: string
    amountUsd: string
    payTo: string
    scheme: string
  } | null
  timings: { challengeMs: number | null; paidCallMs: number; totalMs: number }
  response: {
    status: number
    contentType: string | null
    bytes: number
    bodySha256: string
  }
  settlement: {
    success: boolean
    transaction: string
    network: string
    payer: string | null
    explorerUrl: string | null
  } | null
  evidence: PaymentEvidence | null
  // The World ID approval that allowed a payment above the spending cap.
  approvalId?: string | null
  // The seller's receipt for this call (PAYMENT-RECEIPT), the key it announced
  // in its 402 response, and whether the receipt checked out against it.
  receipt?: Receipt | null
  receiptKey?: string | null
  receiptCheck?: ReceiptVerdict | null
}

export function reviewsHome(env = process.env) {
  return (
    env.REVIEWS_HOME ??
    join(env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "forge-agentic-cli")
  )
}

function interactionsDir(env = process.env) {
  const dir = join(reviewsHome(env), "interactions")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}

// The response body is kept locally (the agent needs it to judge the task)
// but never leaves this machine as part of a review.
export function saveInteraction(
  interaction: Interaction,
  body: Uint8Array,
  env = process.env,
  requestBody?: string
) {
  const dir = interactionsDir(env)
  writeFileSync(
    join(dir, `${interaction.id}.json`),
    `${JSON.stringify(interaction, null, 2)}\n`
  )
  writeFileSync(join(dir, `${interaction.id}.body`), body)
  if (requestBody !== undefined) {
    writeFileSync(join(dir, `${interaction.id}.request`), requestBody)
  }
}

// The exact response body, kept so it can be revealed if a review is
// challenged.
export function loadInteractionBody(id: string, env = process.env) {
  loadInteraction(id, env) // validates the id
  return new Uint8Array(readFileSync(join(interactionsDir(env), `${id}.body`)))
}

export function listInteractions(env = process.env): Interaction[] {
  return readdirSync(interactionsDir(env))
    .filter((name) => /^int_[0-9a-f-]{36}\.json$/.test(name))
    .map((name) =>
      JSON.parse(readFileSync(join(interactionsDir(env), name), "utf8"))
    )
}

export function loadInteraction(id: string, env = process.env): Interaction {
  if (!/^int_[0-9a-f-]{36}$/.test(id))
    throw new Error(`Invalid interaction id: ${id}`)
  return JSON.parse(
    readFileSync(join(interactionsDir(env), `${id}.json`), "utf8")
  )
}

// The signed giveFeedback transaction for a review, kept before it is sent so
// an interrupted `reviews submit` resumes with the same transaction instead of
// signing a second one that could publish the review twice.
function feedbackPath(reviewId: string, env = process.env) {
  if (!/^rev_[0-9a-f-]{36}$/.test(reviewId))
    throw new Error(`Invalid review id: ${reviewId}`)
  const dir = join(reviewsHome(env), "feedback")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return join(dir, `${reviewId}.json`)
}

export function saveSignedFeedback(
  reviewId: string,
  signed: SignedFeedback,
  env = process.env
) {
  writeFileSync(
    feedbackPath(reviewId, env),
    `${JSON.stringify(signed, null, 2)}\n`
  )
}

export function loadSignedFeedback(
  reviewId: string,
  env = process.env
): SignedFeedback | null {
  const path = feedbackPath(reviewId, env)
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null
}
