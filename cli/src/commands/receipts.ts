import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { checkPayment } from "../../../shared/src/evidence.ts"
import {
  asTopicMessage,
  hashscanMessage,
  type HederaNetwork,
  readTopic,
  type ReviewMessage,
} from "../../../shared/src/hcs.ts"
import {
  hashRequest,
  hashResponse,
  type Receipt,
  receiptId,
  verifyReceipt,
} from "../../../shared/src/receipt.ts"
import {
  revealSigningMessage,
  reviewFingerprint,
  reviewSigningMessage,
  type ReviewSubmission,
} from "../../../shared/src/receipt-review.ts"
import { loadAgent } from "../agent.ts"
import type { CliDeps } from "../deps.ts"
import {
  type Interaction,
  listInteractions,
  loadInteraction,
  loadInteractionBody,
  reviewsHome,
} from "../interactions.ts"

// Receipt-backed reviews on the hackathon server: post a review with its
// receipt, challenge one, reveal the response when challenged, and verify any
// review independently against Hedera.

const LOCAL_SERVER = "http://localhost:8787"

const serverOf = (option: string | undefined, deps: CliDeps) =>
  (option ?? deps.env.RECEIPTS_SERVER ?? LOCAL_SERVER).replace(/\/$/, "")

async function api(
  deps: CliDeps,
  url: string,
  init?: { method?: string; body?: unknown }
) {
  const res = await deps.fetch(url, {
    method: init?.method ?? (init?.body === undefined ? "GET" : "POST"),
    headers:
      init?.body === undefined ? {} : { "Content-Type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  })
  const json = (await res.json().catch(() => ({}))) as Record<string, any>
  if (!res.ok) {
    const detail = json.problems ? `: ${json.problems.join("; ")}` : ""
    throw new Error(`${json.error ?? `HTTP ${res.status}`}${detail}`)
  }
  return json
}

function interactionsPath(id: string, deps: CliDeps) {
  return join(reviewsHome(deps.env), "interactions", `${id}.json`)
}

// ---------- post ----------

export const POST_USAGE = `Usage: reviews post <interaction-id> --task <tag> --result <result> [options]

Posts a review of a paid call with the seller's receipt attached. The facts
(status, bytes, response hash) come from what the CLI recorded, not from you.

Options:
  --task <tag>           What the call was for, e.g. invoice-extraction
  --result <result>      full | partial | none | not_checked
  --problems <list>      Comma-separated: incomplete, wrong_data, malformed,
                         stale, unsupported_input, paid_no_result, slow
  --note <text>          Up to 280 characters
  --server <url>         Receipts server (default: RECEIPTS_SERVER or ${LOCAL_SERVER})
`

export async function runPost(argv: string[], deps: CliDeps) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      task: { type: "string" },
      result: { type: "string" },
      problems: { type: "string" },
      note: { type: "string" },
      server: { type: "string" },
    },
  })
  const [id] = positionals
  if (!id || !values.task || !values.result) {
    deps.stderr(POST_USAGE)
    return 1
  }
  const interaction = loadInteraction(id, deps.env)
  if (!interaction.price || !interaction.settlement?.success) {
    throw new Error("That call wasn't paid, so there's nothing to review")
  }
  const requestPath = interactionsPath(id, deps).replace(/\.json$/, ".request")
  const requestBody = existsSync(requestPath)
    ? readFileSync(requestPath, "utf8")
    : null
  const submission: ReviewSubmission = {
    url: interaction.request.endpoint,
    task: values.task,
    claim: {
      result: values.result as ReviewSubmission["claim"]["result"],
      ...(values.problems
        ? { problems: values.problems.split(",").map((p) => p.trim()) }
        : {}),
      ...(values.note ? { note: values.note } : {}),
      output_hash: `sha256:${interaction.response.bodySha256}`,
      output_status: interaction.response.status,
      output_bytes: interaction.response.bytes,
    },
    payment: {
      network: interaction.price.network,
      tx: interaction.settlement.transaction,
      payer: interaction.agent.accountId,
      pay_to: interaction.price.payTo,
      amount: interaction.price.amount,
      asset: interaction.price.asset,
    },
    response_hash: `sha256:${interaction.response.bodySha256}`,
    request_hash: hashRequest({
      method: interaction.request.method,
      url: interaction.request.endpoint,
      body: requestBody,
    }),
    receipt: interaction.receipt ?? null,
  }
  const agent = loadAgent(interaction.agent.name, deps.env)
  const signature = await agent.account.signMessage({
    message: reviewSigningMessage(submission),
  })
  const review = await api(
    deps,
    `${serverOf(values.server, deps)}/receipts/reviews`,
    {
      body: { submission, signature },
    }
  )
  // Remember which review this call backs, for reveals.
  writeFileSync(
    interactionsPath(id, deps),
    `${JSON.stringify({ ...interaction, reviewId: review.id }, null, 2)}\n`
  )
  deps.stdout(`${review.id}\n`)
  deps.stderr(
    [
      `Review ${review.id} posted (${review.signed} receipt).`,
      review.hcs
        ? `On Hedera: ${review.hcs.url}`
        : "Not on Hedera (HCS isn't configured on the server).",
      `Verify: reviews verify ${review.id}`,
    ].join("\n") + "\n"
  )
  return 0
}

// ---------- challenge ----------

export const CHALLENGE_USAGE = `Usage: reviews challenge <review-id> --reason <text> [options]

Challenges a review on the open HCS challenges topic. The reviewer must then
reveal the response; the resolver posts the outcome.

Options:
  --reason <text>     Why the review is wrong
  --evidence <src>    A seller-signed receipt: a file, a URL, or "seller" to
                      fetch the receipt the seller issued for that payment
  --server <url>      Receipts server (default: RECEIPTS_SERVER or ${LOCAL_SERVER})
`

export async function runChallenge(argv: string[], deps: CliDeps) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      reason: { type: "string" },
      evidence: { type: "string" },
      server: { type: "string" },
    },
  })
  const [reviewId] = positionals
  if (!reviewId || !values.reason) {
    deps.stderr(CHALLENGE_USAGE)
    return 1
  }
  const server = serverOf(values.server, deps)
  let evidence: unknown
  if (values.evidence === "seller") {
    const review = await api(deps, `${server}/receipts/reviews/${reviewId}`)
    const origin = new URL(review.url).origin
    evidence = await api(
      deps,
      `${origin}/receipts/issued/${encodeURIComponent(review.payment.tx)}`
    )
    deps.stderr(
      `Evidence: the seller's receipt ${receiptId(evidence as Receipt)}\n`
    )
  } else if (values.evidence?.startsWith("http")) {
    evidence = await api(deps, values.evidence)
  } else if (values.evidence) {
    evidence = JSON.parse(readFileSync(values.evidence, "utf8"))
  }
  const result = await api(deps, `${server}/receipts/challenges`, {
    body: {
      review: reviewId,
      reason: values.reason,
      ...(evidence ? { evidence } : {}),
    },
  })
  deps.stdout(`${result.hcs.sequence}\n`)
  deps.stderr(`Challenge posted to Hedera: ${result.hcs.url}\n`)
  return 0
}

// ---------- reveal ----------

export const REVEAL_USAGE = `Usage: reviews reveal [<review-id>] --agent <name> [--watch]

Reveals the saved response for challenged reviews written by this agent. The
body goes only to the resolver, which checks it against the receipt and
deletes it.

Options:
  --agent <name>     The reviewing agent (default: REVIEWS_AGENT)
  --watch            Keep checking for new challenges every few seconds
  --server <url>     Receipts server (default: RECEIPTS_SERVER or ${LOCAL_SERVER})
`

export async function runReveal(argv: string[], deps: CliDeps) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      agent: { type: "string" },
      watch: { type: "boolean", default: false },
      server: { type: "string" },
    },
  })
  const agentName = values.agent ?? deps.env.REVIEWS_AGENT
  if (!agentName) {
    deps.stderr(REVEAL_USAGE)
    return 1
  }
  const agent = loadAgent(agentName, deps.env)
  const server = serverOf(values.server, deps)
  const revealed = new Set<string>()
  for (;;) {
    const { challenges } = await api(
      deps,
      `${server}/receipts/challenges?open=1&reviewer=${agent.account.address}`
    )
    for (const ch of challenges as {
      review: string
      tx: string
      reason: string
    }[]) {
      if (positionals[0] && ch.review !== positionals[0]) continue
      if (revealed.has(ch.review)) continue
      const interaction = listInteractions(deps.env).find(
        (i: Interaction & { reviewId?: string }) =>
          i.reviewId === ch.review || i.settlement?.transaction === ch.tx
      )
      if (!interaction) {
        deps.stderr(
          `${ch.review}: no saved response for this review; it will stop counting\n`
        )
        revealed.add(ch.review)
        continue
      }
      const body = loadInteractionBody(interaction.id, deps.env)
      const signature = await agent.account.signMessage({
        message: revealSigningMessage(ch.review, hashResponse(body)),
      })
      const result = await api(
        deps,
        `${server}/receipts/reviews/${ch.review}/reveal`,
        {
          body: { body: Buffer.from(body).toString("base64"), signature },
        }
      )
      revealed.add(ch.review)
      const last = result.challenges.at(-1)
      deps.stderr(
        `${ch.review}: challenged ("${ch.reason}"), revealed ${body.byteLength} bytes` +
          (last?.resolution
            ? ` → ${last.resolution.outcome}: ${last.resolution.reasons.join("; ")}`
            : "") +
          "\n"
      )
    }
    if (!values.watch) return 0
    await new Promise((resolve) => setTimeout(resolve, deps.pollMs ?? 3000))
  }
}

// ---------- verify ----------

export const VERIFY_USAGE = `Usage: reviews verify <review-id> [--server <url>]

Checks a review independently: its receipt signature, its payment on the
Hedera mirror node, its fingerprint against the message on the HCS receipts
topic, and its challenge history on the challenges topic.
`

export async function runVerify(argv: string[], deps: CliDeps) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { server: { type: "string" }, output: { type: "string" } },
  })
  const [reviewId] = positionals
  if (!reviewId) {
    deps.stderr(VERIFY_USAGE)
    return 1
  }
  const server = serverOf(values.server, deps)
  const review = await api(deps, `${server}/receipts/reviews/${reviewId}`)
  const { network, topics } = (await api(
    deps,
    `${server}/receipts/topics`
  )) as {
    network: HederaNetwork
    topics: { receipts: { id: string }; challenges: { id: string } } | null
  }
  const mirror = deps.mirror ?? { fetch: deps.fetch }
  const checks: { ok: boolean; text: string }[] = []
  const check = (ok: boolean, text: string) => checks.push({ ok, text })

  // 1. The receipt.
  const receipt = review.receipt as Receipt | null
  if (receipt) {
    const verdict = await verifyReceipt(receipt, {
      key: review.seller_key ?? undefined,
    })
    check(
      verdict.status === "signed",
      verdict.status === "signed"
        ? `Receipt signed by the seller's key ${verdict.signer}`
        : verdict.status === "unsigned"
          ? "Receipt is unsigned"
          : `Receipt invalid: ${verdict.reason}`
    )
    check(
      receipt.response_hash === review.response_hash,
      "Receipt's response hash matches the review"
    )
  } else {
    check(true, "No receipt: the review is marked unsigned")
  }

  // 2. The payment, on the mirror node.
  const payment = await checkPayment(
    {
      transactionId: review.payment.tx,
      token: review.payment.asset,
      from: review.payment.payer,
      to: review.payment.pay_to,
      amount: BigInt(review.payment.amount),
    },
    { ...mirror, attempts: 1 }
  )
  check(
    payment.status === "verified",
    payment.status === "verified"
      ? `Payment ${review.payment.tx} verified on the mirror node`
      : `Payment not verified: ${payment.reason}`
  )

  // 3. The fingerprint, against what was posted to HCS at review time.
  const fingerprint = reviewFingerprint({
    id: review.id,
    url: review.url,
    task: review.task,
    claim: review.claim,
    tx: review.payment.tx,
    payer: review.payment.payer,
    reviewer: review.reviewer,
    receipt: receipt ? receiptId(receipt) : null,
    response_hash: review.response_hash,
    created_at: review.created_at,
  })
  check(
    fingerprint === review.fingerprint,
    "Fingerprint matches the review's fields"
  )
  let onChain: { sequence: number; message: ReviewMessage } | null = null
  if (topics) {
    const messages = await readTopic(topics.receipts.id, mirror)
    for (const m of messages) {
      const message = asTopicMessage(m.message)
      if (message?.t === "review" && message.id === review.id) {
        onChain = { sequence: m.sequence, message }
        break
      }
    }
    check(
      !!onChain && onChain.message.fp === fingerprint,
      onChain
        ? onChain.message.fp === fingerprint
          ? `On Hedera, unchanged since review time: ${hashscanMessage(network, topics.receipts.id, onChain.sequence)}`
          : "The review differs from what was posted to Hedera"
        : "Not found on the HCS receipts topic"
    )
  }

  // 4. Challenges and outcomes, straight from the challenges topic.
  const history: string[] = []
  let overturned = false
  if (topics) {
    for (const m of await readTopic(topics.challenges.id, mirror)) {
      const message = asTopicMessage(m.message)
      if (!message || !("review" in message) || message.review !== review.id)
        continue
      const link = hashscanMessage(network, topics.challenges.id, m.sequence)
      if (message.t === "challenge") {
        history.push(
          `  #${m.sequence} challenged by ${m.payer}: "${message.reason}" ${link}`
        )
      } else if (message.t === "resolution") {
        overturned = message.outcome === "overturned"
        history.push(
          `  #${m.sequence} ${message.outcome} (challenge #${message.challenge}): ${message.reasons.join("; ")} ${link}`
        )
      }
    }
  }

  const failed = checks.some((c) => !c.ok)
  if (values.output === "json") {
    deps.stdout(
      `${JSON.stringify({ review: review.id, status: review.status, checks, history }, null, 2)}\n`
    )
  } else {
    deps.stdout(
      [
        `Review ${review.id} (${review.status === "counted" ? "counts" : review.status === "challenged" ? "challenged" : "doesn't count"})`,
        ...checks.map((c) => `${c.ok ? "✓" : "✗"} ${c.text}`),
        history.length ? "Challenges:" : "No challenges.",
        ...history,
        overturned ? "Outcome: overturned, the review stops counting." : "",
      ]
        .filter(Boolean)
        .join("\n") + "\n"
    )
  }
  return failed ? 1 : 0
}
