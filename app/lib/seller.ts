// The demo seller's dashboard: its API as announced in the 402, the reviews
// of it, and challenging one with the receipt the seller signed.
import { getReview, RECEIPTS_API_URL, type ReviewAudit } from "@/lib/receipts"

// The demo seller's API (Scrapper Merch API); SELLER_API_PATHS overrides it.
export const SELLER_PATHS = (process.env.SELLER_API_PATHS ?? "/b/pages/extract")
  .split(",")
  .map((p) => p.trim())
  .filter(Boolean)

// Where the seller's own receipt log lives (the demo seller runs on the same
// server as the receipts API).
export const SELLER_URL = (process.env.SELLER_URL ?? RECEIPTS_API_URL).replace(
  /\/$/,
  ""
)

export interface SellerApi {
  url: string
  name: string | null
  price: string | null
  payTo: string | null
  receiptKey: string | null
}

// Reads what the seller announces in its 402 response.
export async function sellerApis(): Promise<SellerApi[]> {
  return Promise.all(
    SELLER_PATHS.map(async (path) => {
      const url = `${SELLER_URL}${path}`
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
          cache: "no-store",
          signal: AbortSignal.timeout(8000),
        })
        const header = res.headers.get("payment-required")
        if (!header) throw new Error("no 402")
        const required = JSON.parse(
          Buffer.from(header, "base64").toString("utf8")
        )
        const accept = required.accepts?.[0]
        return {
          url,
          name: required.resource?.serviceName ?? null,
          price: accept
            ? `$${(Number(accept.amount) / 1e6).toFixed(2)} USDC`
            : null,
          payTo: accept?.payTo ?? null,
          receiptKey: required.extensions?.receipts?.key ?? null,
        }
      } catch {
        return { url, name: null, price: null, payTo: null, receiptKey: null }
      }
    })
  )
}

// Every receipt review of the seller's endpoints, newest first, in full.
export async function sellerReviews(): Promise<ReviewAudit[] | null> {
  try {
    const res = await fetch(`${RECEIPTS_API_URL}/receipts/reviews`, {
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) return null
    const { reviews } = (await res.json()) as {
      reviews: { id: string; url: string }[]
    }
    const mine = reviews.filter((r) => {
      try {
        return SELLER_PATHS.includes(new URL(r.url).pathname)
      } catch {
        return false
      }
    })
    const full = await Promise.all(mine.reverse().map((r) => getReview(r.id)))
    return full.filter((r): r is ReviewAudit => r !== null)
  } catch {
    return null
  }
}

// Challenges a review on Hedera with the receipt the seller issued for its
// payment. Returns an error message, or null on success.
export async function challengeWithReceipt(id: string, reason: string) {
  const review = await getReview(id)
  if (!review) return "That review doesn't exist"
  const issued = await fetch(
    `${SELLER_URL}/receipts/issued/${encodeURIComponent(review.payment.tx)}`,
    { cache: "no-store", signal: AbortSignal.timeout(8000) }
  )
  if (!issued.ok) return "We have no receipt for that payment"
  const evidence = await issued.json()
  const res = await fetch(`${RECEIPTS_API_URL}/receipts/challenges`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ review: id, reason, evidence }),
    cache: "no-store",
    // The API answers once the challenge is open, which can take a few
    // seconds while the mirror node catches up.
    signal: AbortSignal.timeout(45_000),
  })
  if (!res.ok) {
    const { error } = (await res.json().catch(() => ({}))) as { error?: string }
    return error ?? `The challenge failed (HTTP ${res.status})`
  }
  return null
}
