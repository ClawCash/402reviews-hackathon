// The receipts demo, end to end against a running server:
//
//   1. An honest agent pays demo page API A to extract a web page, and gets a
//      signed receipt. API A cuts the text off but says the page is complete.
//   2. Its review and receipt go to the HCS receipts topic.
//   3. A rival agent pays API B, then tries a false "charged, nothing returned"
//      review. With the receipt attached it's refused; hiding the receipt, it
//      gets in, marked unsigned.
//   4. The seller challenges it with the receipt it signed; the rival's CLI
//      reveals the response; the resolver overturns the review.
//   5. `reviews verify` reads the outcome back from Hedera.
//
//   npm run demo:receipts -- [--server http://localhost:8787] [--honest a] [--rival b] [--page <url>]
import { pathToFileURL } from "node:url"
import { parseArgs, styleText } from "node:util"
import { run } from "../../cli/src/index.ts"
import type { CliDeps } from "../../cli/src/deps.ts"
import { loadAgent } from "../../cli/src/agent.ts"
import { listInteractions } from "../../cli/src/interactions.ts"
import { hashResponse } from "../../shared/src/receipt.ts"
import {
  reviewSigningMessage,
  type ReviewSubmission,
} from "../../shared/src/receipt-review.ts"

const TASK = "web-extraction"
// A long, stable public page, so API A's cut-off shows.
export const DEMO_PAGE =
  "https://en.wikipedia.org/wiki/List_of_HTTP_status_codes"

// One line on what the API returned, from the response body.
function returned(stdout: string) {
  try {
    const page = JSON.parse(stdout) as {
      text?: string
      truncated?: boolean
      title?: string
    }
    return `Returned "${page.title}": ${page.text?.length ?? 0} characters of text, truncated: ${page.truncated}`
  } catch {
    return ""
  }
}

export async function runReceiptsDemo(
  options: {
    server: string
    honest: string
    rival: string
    pauseMs?: number
    retryMs?: number
    page?: string
  },
  deps: Omit<CliDeps, "stdout" | "stderr">,
  say: (text: string) => void
) {
  const server = options.server.replace(/\/$/, "")
  const out: { stdout: string; stderr: string } = { stdout: "", stderr: "" }
  const cli = async (...argv: string[]) => {
    out.stdout = ""
    out.stderr = ""
    const code = await run(argv, {
      ...deps,
      env: { ...deps.env, RECEIPTS_SERVER: server },
      stdout: (t) => (out.stdout += t),
      stderr: (t) => (out.stderr += t),
    })
    return { code, stdout: out.stdout, stderr: out.stderr }
  }
  const step = (n: number, title: string) =>
    say(`\n${styleText("bold", `${n}. ${title}`)}`)
  const show = (text: string) =>
    say(
      text
        .trim()
        .split("\n")
        .map((l) => `   ${l}`)
        .join("\n")
    )
  const pause = () => new Promise((r) => setTimeout(r, options.pauseMs ?? 0))
  const newest = (since: Set<string>) => {
    const fresh = listInteractions(deps.env).filter((i) => !since.has(i.id))
    if (!fresh.length) throw new Error("The paid call wasn't recorded")
    return fresh.sort((a, b) => a.startedAt.localeCompare(b.startedAt)).at(-1)!
  }
  const known = () => new Set(listInteractions(deps.env).map((i) => i.id))
  const body = JSON.stringify({ url: options.page ?? DEMO_PAGE })

  step(
    1,
    "An honest agent pays page API A to extract a web page, with a signed receipt"
  )
  let before = known()
  let r = await cli(
    "pay",
    `${server}/a/pages/extract`,
    "--agent",
    options.honest,
    "--json",
    body
  )
  if (r.code !== 0) throw new Error(r.stderr)
  show(`${returned(r.stdout)}\n${r.stderr}`)
  const honestCall = newest(before)
  await pause()

  step(2, "Its review and receipt are recorded on Hedera")
  r = await cli(
    "post",
    honestCall.id,
    "--task",
    TASK,
    "--result",
    "partial",
    "--problems",
    "incomplete",
    "--note",
    "Cut the text off after 600 characters but said the page was complete"
  )
  if (r.code !== 0) throw new Error(r.stderr)
  const honestReview = r.stdout.trim()
  show(r.stderr)
  await pause()

  step(3, `A rival agent pays API B, then posts "charged, nothing returned"`)
  before = known()
  r = await cli(
    "pay",
    `${server}/b/pages/extract`,
    "--agent",
    options.rival,
    "--json",
    body
  )
  if (r.code !== 0) throw new Error(r.stderr)
  show(`${returned(r.stdout)}\n${r.stderr.split("\n").slice(0, 3).join("\n")}`)
  const rivalCall = newest(before)
  r = await cli(
    "post",
    rivalCall.id,
    "--task",
    TASK,
    "--result",
    "none",
    "--problems",
    "paid_no_result"
  )
  show(`With the receipt attached: refused.\n${r.stderr}`)
  const lie = await postHidingReceipt(server, rivalCall, options.rival, deps)
  show(
    `Hiding the receipt: accepted, marked ${lie.signed}.\n` +
      `Review ${lie.id}\nOn Hedera: ${lie.hcs?.url ?? "(HCS not configured)"}`
  )
  await pause()

  step(
    4,
    "The seller challenges it; the rival's CLI reveals; the resolver decides"
  )
  r = await cli(
    "challenge",
    lie.id,
    "--reason",
    "We returned the full page with HTTP 200; this is the receipt we signed",
    "--evidence",
    "seller"
  )
  if (r.code !== 0) throw new Error(r.stderr)
  show(r.stderr)
  // Normally the server answers once the challenge is open; if the mirror
  // node is slow, keep checking for up to 30 seconds.
  for (let i = 0; i < 15; i++) {
    r = await cli("reveal", "--agent", options.rival)
    if (r.stderr.trim()) break
    await new Promise((resolve) => setTimeout(resolve, options.retryMs ?? 2000))
  }
  show(r.stderr || "No open challenge reached the resolver in time.")
  await pause()

  step(5, "Anyone can check the outcome against Hedera")
  r = await cli("verify", lie.id)
  show(r.stdout)
  r = await cli("verify", honestReview)
  show(r.stdout)
  return { honestReview, lie: lie.id }
}

// What a dishonest agent does by hand: sign a review that hides the receipt
// and commits to an empty response.
async function postHidingReceipt(
  server: string,
  call: ReturnType<typeof listInteractions>[number],
  agentName: string,
  deps: Omit<CliDeps, "stdout" | "stderr">
) {
  if (!call.price || !call.settlement)
    throw new Error("The rival's call wasn't paid")
  const submission: ReviewSubmission = {
    url: call.request.endpoint,
    task: TASK,
    claim: { result: "none", problems: ["paid_no_result"], output_bytes: 0 },
    payment: {
      network: call.price.network,
      tx: call.settlement.transaction,
      payer: call.agent.accountId,
      pay_to: call.price.payTo,
      amount: call.price.amount,
      asset: call.price.asset,
    },
    response_hash: hashResponse(""),
    request_hash: null,
    receipt: null,
  }
  const signature = await loadAgent(agentName, deps.env).account.signMessage({
    message: reviewSigningMessage(submission),
  })
  const res = await deps.fetch(`${server}/receipts/reviews`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ submission, signature }),
  })
  const json = (await res.json()) as Record<string, any>
  if (!res.ok) throw new Error(`The rival's review was refused: ${json.error}`)
  return json
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { values } = parseArgs({
    options: {
      server: {
        type: "string",
        default: process.env.RECEIPTS_SERVER ?? "http://localhost:8787",
      },
      honest: { type: "string", default: "a" },
      rival: { type: "string", default: "b" },
      page: { type: "string", default: DEMO_PAGE },
      pause: { type: "string", default: "1500" },
    },
  })
  const { hederaReputation } = await import("../../cli/src/reputation.ts")
  await runReceiptsDemo(
    {
      server: values.server!,
      honest: values.honest!,
      rival: values.rival!,
      page: values.page,
      pauseMs: Number(values.pause),
    },
    { fetch, env: process.env, reputation: hederaReputation() },
    (text) => console.log(text)
  )
}
