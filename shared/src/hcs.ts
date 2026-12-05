// Hedera Consensus Service: the public, append-only record of receipts and
// challenges. Writes go through the SDK (server/src/hedera/hcs.ts); reads go
// through the mirror node here, so anyone can check the log without us.

export type HederaNetwork = "testnet" | "mainnet"

export const MIRROR_NODES: Record<HederaNetwork, string> = {
  testnet: "https://testnet.mirrornode.hedera.com",
  mainnet: "https://mainnet.mirrornode.hedera.com",
}

export const hashscanTopic = (network: HederaNetwork, topicId: string) =>
  `https://hashscan.io/${network}/topic/${topicId}`

export const hashscanMessage = (
  network: HederaNetwork,
  topicId: string,
  sequence: number
) => `https://hashscan.io/${network}/topic/${topicId}/message/${sequence}`

// ---------- messages ----------

// One per review, on the `receipts` topic (only 402reviews can post).
export interface ReviewMessage {
  t: "review"
  v: 1
  id: string
  // sha256 over the review's public fields (see reviewFingerprint).
  fp: string
  // Content address of the receipt (shared/src/receipt.ts receiptId), or null
  // for reviews that came without one.
  receipt: string | null
  signed: "signed" | "unsigned"
  response_hash: string | null
  tx: string | null
  src?: string
}

// Anyone may post to the `challenges` topic.
export interface ChallengeMessage {
  t: "challenge"
  v: 1
  review: string
  reason: string
  // A seller-signed receipt (JSON) offered as evidence, if any.
  evidence?: unknown
}

// The resolver's decision, also on the `challenges` topic.
export interface ResolutionMessage {
  t: "resolution"
  v: 1
  review: string
  // Sequence number of the challenge message this resolves.
  challenge: number
  outcome: "upheld" | "overturned"
  reasons: string[]
}

export type TopicMessage = ReviewMessage | ChallengeMessage | ResolutionMessage

// ---------- mirror node reads ----------

export interface MirrorTopicDeps {
  fetch: typeof fetch
  mirrorNode?: string
}

export interface ReadMessage<T = unknown> {
  sequence: number
  consensusTimestamp: string
  // The account that paid for the message (the poster).
  payer: string
  message: T | null
  raw: string
}

interface MirrorMessage {
  sequence_number: number
  consensus_timestamp: string
  payer_account_id: string
  message: string
  chunk_info?: {
    number: number
    total: number
    initial_transaction_id?: {
      account_id: string
      transaction_valid_start: string
    }
  } | null
}

// Messages after `afterSequence`, oldest first. Chunked messages (over 1 KB)
// are reassembled and reported under their first chunk's sequence number.
export async function readTopic(
  topicId: string,
  deps: MirrorTopicDeps,
  options: { afterSequence?: number; limit?: number } = {}
): Promise<ReadMessage[]> {
  const base = deps.mirrorNode ?? MIRROR_NODES.testnet
  let next: string | null =
    `/api/v1/topics/${topicId}/messages?order=asc&limit=${options.limit ?? 100}` +
    (options.afterSequence ? `&sequencenumber=gt:${options.afterSequence}` : "")
  const raw: MirrorMessage[] = []
  while (next) {
    const res = await deps.fetch(`${base}${next}`, {
      headers: { Accept: "application/json" },
    })
    if (res.status === 404) return []
    if (!res.ok) throw new Error(`Mirror node returned HTTP ${res.status}`)
    const page = (await res.json()) as {
      messages: MirrorMessage[]
      links?: { next?: string | null }
    }
    raw.push(...page.messages)
    next = page.messages.length ? (page.links?.next ?? null) : null
  }
  const out: ReadMessage[] = []
  const pending = new Map<string, { first: MirrorMessage; parts: string[] }>()
  for (const m of raw) {
    const chunk = m.chunk_info
    if (!chunk || chunk.total <= 1) {
      out.push(decode(m, Buffer.from(m.message, "base64").toString("utf8")))
      continue
    }
    const key = `${chunk.initial_transaction_id?.account_id}@${chunk.initial_transaction_id?.transaction_valid_start}`
    const entry = pending.get(key) ?? { first: m, parts: [] }
    entry.parts[chunk.number - 1] = Buffer.from(m.message, "base64").toString(
      "utf8"
    )
    pending.set(key, entry)
    if (entry.parts.filter((p) => p !== undefined).length === chunk.total) {
      out.push(decode(entry.first, entry.parts.join("")))
      pending.delete(key)
    }
  }
  return out.sort((a, b) => a.sequence - b.sequence)
}

function decode(m: MirrorMessage, text: string): ReadMessage {
  let message: unknown = null
  try {
    message = JSON.parse(text)
  } catch {
    message = null
  }
  return {
    sequence: m.sequence_number,
    consensusTimestamp: m.consensus_timestamp,
    payer: m.payer_account_id,
    message,
    raw: text,
  }
}

// Narrows an untrusted topic message to a known shape, or null.
export function asTopicMessage(value: unknown): TopicMessage | null {
  if (!value || typeof value !== "object") return null
  const m = value as Record<string, unknown>
  if (m.v !== 1) return null
  if (
    m.t === "review" &&
    typeof m.id === "string" &&
    typeof m.fp === "string"
  ) {
    return m as unknown as ReviewMessage
  }
  if (
    m.t === "challenge" &&
    typeof m.review === "string" &&
    typeof m.reason === "string" &&
    m.reason.length <= 500
  ) {
    return m as unknown as ChallengeMessage
  }
  if (
    m.t === "resolution" &&
    typeof m.review === "string" &&
    typeof m.challenge === "number" &&
    (m.outcome === "upheld" || m.outcome === "overturned") &&
    Array.isArray(m.reasons)
  ) {
    return m as unknown as ResolutionMessage
  }
  return null
}
