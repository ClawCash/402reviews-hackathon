// Receipt-backed reviews from the hackathon API (the /receipts routes) and
// the Hedera mirror node. Pages render on every request: challenges resolve
// within seconds during a demo.

export const RECEIPTS_API_URL = (
  process.env.RECEIPTS_API_URL ??
  "https://api-production-2ef87674.up.railway.app"
).replace(/\/$/, "")

const MIRROR = "https://testnet.mirrornode.hedera.com"

export type Status = "counted" | "challenged" | "not_counted"

export interface Posted {
  topicId: string
  sequence: number
  transactionId: string
  url: string
}

export interface ReviewSummary {
  id: string
  url: string
  task: string
  result: string
  problems: string[]
  signed: "signed" | "unsigned"
  status: Status
  created_at: string
  hcs: Posted | null
}

export interface Receipt {
  v: 1
  resource: string
  payment: {
    network: string
    tx: string
    payer: string
    pay_to: string
    amount: string
    asset?: string
  }
  request_hash: string
  response_hash: string
  status: number
  bytes: number
  issued_at: string
  signer?: string
  sig?: string
}

export interface ChallengeView {
  sequence: number
  url: string | null
  reason: string
  challenger: string
  evidence: { receipt: string } | null
  opened_at: string
  deadline: string
  revealed: boolean
  resolution: {
    outcome: "upheld" | "overturned"
    reasons: string[]
    at: string
    hcs: Posted | null
  } | null
}

export interface ReviewAudit {
  id: string
  url: string
  task: string
  claim: {
    result: string
    problems?: string[]
    note?: string
    output_hash?: string
    output_status?: number
    output_bytes?: number
  }
  payment: Receipt["payment"] & { url: string }
  reviewer: string
  created_at: string
  status: Status
  signed: "signed" | "unsigned"
  seller_key: string | null
  response_hash: string
  request_hash: string | null
  receipt: Receipt | null
  receipt_id: string | null
  receipt_check:
    | { status: "signed"; signer: string }
    | { status: "unsigned" }
    | { status: "invalid"; reason: string }
  fingerprint: string
  hcs: Posted | null
  challenges: ChallengeView[]
}

export interface Topics {
  network: "testnet" | "mainnet"
  topics: Record<
    "receipts" | "challenges" | "keys",
    { id: string; url: string }
  > | null
}

async function get<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(`${RECEIPTS_API_URL}${path}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    })
    return res.ok ? ((await res.json()) as T) : null
  } catch {
    return null
  }
}

export const getReviews = () =>
  get<{ reviews: ReviewSummary[] }>("/receipts/reviews").then(
    (r) => r?.reviews ?? null
  )

export const getReview = (id: string) =>
  /^rr_[0-9a-f-]{36}$/.test(id)
    ? get<ReviewAudit>(`/receipts/reviews/${id}`)
    : Promise.resolve(null)

export const getTopics = () => get<Topics>("/receipts/topics")

// How many messages a topic holds: its latest sequence number.
export async function topicCount(topicId: string): Promise<number | null> {
  try {
    const res = await fetch(
      `${MIRROR}/api/v1/topics/${topicId}/messages?order=desc&limit=1`,
      { next: { revalidate: 15 }, signal: AbortSignal.timeout(6000) }
    )
    if (!res.ok) return null
    const { messages } = (await res.json()) as {
      messages: { sequence_number: number }[]
    }
    return messages[0]?.sequence_number ?? 0
  } catch {
    return null
  }
}

export const usdc = (amount: string) =>
  `$${(Number(amount) / 1e6).toFixed(Number(amount) % 10000 ? 4 : 2)}`

export const shortHash = (value: string, keep = 10) =>
  value.length > keep * 2 + 3
    ? `${value.slice(0, keep + 7)}…${value.slice(-keep)}`
    : value

export const shortAddress = (value: string) =>
  /^0x[0-9a-fA-F]{40}$/.test(value)
    ? `${value.slice(0, 6)}…${value.slice(-4)}`
    : value

export const endpointOf = (url: string) => {
  try {
    const u = new URL(url)
    return `${u.host}${u.pathname}`
  } catch {
    return url
  }
}

// Names of the demo APIs on the receipts server (server/src/pages.ts and
// server/src/demo-apis.ts), so a list reads "Scraper API" instead of a URL.
const DEMO_API_NAMES: Record<string, string> = {
  "/a/pages/extract": "QuickScrape API",
  "/b/pages/extract": "Scraper API",
  "/a/invoices/extract": "Demo Invoice API A",
  "/b/invoices/extract": "Demo Invoice API B",
}

export const apiName = (url: string): string | null => {
  try {
    const u = new URL(url)
    if (new URL(RECEIPTS_API_URL).host !== u.host) return null
    return DEMO_API_NAMES[u.pathname] ?? null
  } catch {
    return null
  }
}

export const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short",
  })
