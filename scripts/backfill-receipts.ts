// Loads the existing reviews from the live API into the HCS receipts topic,
// marked unsigned, so the log holds real data from day one. Safe to rerun:
// reviews already on the topic are skipped.
//
//   npm run receipts:backfill [-- --limit 10]
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"
import {
  asTopicMessage,
  hashscanTopic,
  type MirrorTopicDeps,
  readTopic,
} from "../shared/src/hcs.ts"
import {
  type HcsPublisher,
  mirrorNodeFor,
  operatorClient,
  sdkPublisher,
  topicsFromEnv,
} from "../server/src/hedera/hcs.ts"

export interface LiveFingerprint {
  id: string
  domain: string
  fingerprint: string
  created_at: string
}

export async function backfill(deps: {
  reviews: LiveFingerprint[]
  publisher: HcsPublisher
  topicId: string
  mirror: MirrorTopicDeps
  source: string
  limit?: number
  log?: (line: string) => void
}) {
  const posted = new Set<string>()
  for (const m of await readTopic(deps.topicId, deps.mirror)) {
    const message = asTopicMessage(m.message)
    if (message?.t === "review") posted.add(message.id)
  }
  let count = 0
  for (const review of deps.reviews) {
    if (posted.has(review.id)) continue
    if (deps.limit !== undefined && count >= deps.limit) break
    const result = await deps.publisher.submit(deps.topicId, {
      t: "review",
      v: 1,
      id: review.id,
      fp: review.fingerprint,
      receipt: null,
      signed: "unsigned",
      response_hash: null,
      tx: null,
      src: deps.source,
    })
    count++
    deps.log?.(`#${result.sequence} ${review.id} (${review.domain})`)
  }
  return { posted: count, skipped: posted.size }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { values } = parseArgs({ options: { limit: { type: "string" } } })
  const operator = operatorClient(process.env)
  const topics = topicsFromEnv(process.env)
  if (!operator || !topics) {
    console.error(
      "Set HEDERA_OPERATOR_ID, HEDERA_OPERATOR_KEY, RECEIPTS_TOPIC_ID and CHALLENGES_TOPIC_ID"
    )
    process.exit(1)
  }
  const live = (
    process.env.LIVE_API_URL ?? "https://api.402reviews.xyz"
  ).replace(/\/$/, "")
  const res = await fetch(`${live}/v1/fingerprints`)
  if (!res.ok)
    throw new Error(`${live}/v1/fingerprints returned HTTP ${res.status}`)
  const { reviews } = (await res.json()) as { reviews: LiveFingerprint[] }
  console.error(`${reviews.length} reviews on ${live}`)
  const result = await backfill({
    reviews,
    publisher: sdkPublisher(operator.client, operator.network),
    topicId: topics.receipts,
    mirror: { fetch, mirrorNode: mirrorNodeFor(process.env) },
    source: new URL(live).hostname,
    limit: values.limit ? Number(values.limit) : undefined,
    log: (line) => console.error(line),
  })
  operator.client.close()
  console.error(
    `Posted ${result.posted}, ${result.skipped} were already there: ${hashscanTopic(operator.network, topics.receipts)}`
  )
}
