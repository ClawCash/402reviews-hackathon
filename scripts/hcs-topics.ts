// Creates the HCS topics: `receipts` (only the operator can post), and
// `challenges` and `keys` (anyone can post). Prints the lines for .env.
//
//   npm run hcs:topics
import { hashscanTopic } from "../shared/src/hcs.ts"
import { createTopic, operatorClient } from "../server/src/hedera/hcs.ts"

const operator = operatorClient(process.env)
if (!operator) {
  console.error(
    "Set HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY (see .env.example)"
  )
  process.exit(1)
}

const wanted = [
  {
    env: "RECEIPTS_TOPIC_ID",
    memo: "402reviews receipts: one message per review",
    restricted: true,
  },
  {
    env: "CHALLENGES_TOPIC_ID",
    memo: "402reviews challenges: anyone may challenge a review",
    restricted: false,
  },
  {
    env: "KEYS_TOPIC_ID",
    memo: "402reviews keys: sellers' receipt keys, authorized by their payout wallet",
    restricted: false,
  },
]

const lines: string[] = []
for (const topic of wanted) {
  if (process.env[topic.env]) {
    console.error(
      `${topic.env} is already set (${process.env[topic.env]}); skipping`
    )
    continue
  }
  const id = await createTopic(operator, {
    memo: topic.memo,
    restricted: topic.restricted,
  })
  console.error(`${topic.env}: ${hashscanTopic(operator.network, id)}`)
  lines.push(`${topic.env}=${id}`)
}
operator.client.close()
if (lines.length) {
  console.log(lines.join("\n"))
  console.error("\nAdd the lines above to .env")
}
