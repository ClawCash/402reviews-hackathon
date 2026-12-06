// Shared pieces of the receipts demo scripts: running CLI commands in
// process, buying a call, the hidden-receipt lie, and readable output.
import { styleText } from "node:util"
import { run } from "../../cli/src/index.ts"
import type { CliDeps } from "../../cli/src/deps.ts"
import { loadAgent } from "../../cli/src/agent.ts"
import type { Interaction } from "../../cli/src/interactions.ts"
import { hashResponse } from "../../shared/src/receipt.ts"
import {
  reviewSigningMessage,
  type ReviewSubmission,
} from "../../shared/src/receipt-review.ts"

export const TASK = "web-extraction"
// A long, stable public page, so QuickScrape's cut-off shows.
export const DEMO_PAGE =
  "https://en.wikipedia.org/wiki/List_of_HTTP_status_codes"
export const HONEST_SELLER_API = "/b/pages/extract"
export const COMPETITOR_API = "/a/pages/extract"
export const DEFAULT_SITE = "https://402reviews-hackathon.vercel.app"

export type DemoDeps = Omit<CliDeps, "stdout" | "stderr">

export const n = (x: number) => x.toLocaleString("en-US")

export interface Audit {
  id: string
  status: "counted" | "challenged" | "not_counted"
  signed: "signed" | "unsigned"
  hcs: { url: string } | null
  challenges: {
    sequence: number
    url: string | null
    reason: string
    challenger: string
    evidence: { receipt: string } | null
    deadline: string
    revealed: boolean
    resolution: {
      outcome: "upheld" | "overturned"
      reasons: string[]
      hcs: { url: string } | null
    } | null
  }[]
}

export function kit(
  server: string,
  deps: DemoDeps,
  say: (text: string) => void
) {
  server = server.replace(/\/$/, "")
  const cli = async (...argv: string[]) => {
    const out = { stdout: "", stderr: "" }
    const code = await run(argv, {
      ...deps,
      env: { ...deps.env, RECEIPTS_SERVER: server },
      stdout: (t) => (out.stdout += t),
      stderr: (t) => (out.stderr += t),
    })
    return { code, ...out }
  }
  const audit = async (id: string) =>
    (await (
      await deps.fetch(`${server}/receipts/reviews/${id}`)
    ).json()) as Audit

  const ui = {
    title: (text: string) => say(styleText("bold", text)),
    step: (num: number, title: string) =>
      say(`\n${styleText("bold", `${num}. ${title}`)}`),
    ok: (text: string) => say(`   ${styleText("green", "✓")} ${text}`),
    no: (text: string) => say(`   ${styleText("red", "✗")} ${text}`),
    warn: (text: string) => say(`   ${styleText("yellow", "!")} ${text}`),
    note: (text: string) => say(`     ${text}`),
    link: (label: string, url: string | null | undefined) => {
      if (url) say(`     ${styleText("dim", `${label}: ${url}`)}`)
    },
  }

  async function buy(agent: string, path: string, page = DEMO_PAGE) {
    const r = await cli(
      "pay",
      `${server}${path}`,
      "--agent",
      agent,
      "--json",
      JSON.stringify({ url: page }),
      "--output",
      "json"
    )
    if (r.code !== 0) throw new Error(r.stderr || r.stdout)
    const { interaction, body } = JSON.parse(r.stdout) as {
      interaction: Interaction
      body: string
    }
    const extracted = JSON.parse(body) as { title?: string; text?: string }
    return { interaction, page: extracted, chars: extracted.text?.length ?? 0 }
  }

  const receiptLine = (i: Interaction) =>
    i.receiptCheck?.status === "signed"
      ? ui.ok("The seller signed a receipt for this exact response")
      : ui.warn("No valid receipt from the seller")

  // What a dishonest agent does by hand: sign a review that hides the
  // receipt and commits to an empty response.
  async function postHidingReceipt(call: Interaction, agentName: string) {
    if (!call.price || !call.settlement) throw new Error("The call wasn't paid")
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
    if (!res.ok) throw new Error(`The fake review was refused: ${json.error}`)
    return json as { id: string; signed: string; hcs: { url: string } | null }
  }

  // The full attack, as QuickScrape's agent: buy from Scrapper Merch API,
  // try the lie with the receipt (refused), then without it (accepted).
  async function fakeReview(agent: string, page?: string) {
    const call = await buy(agent, HONEST_SELLER_API, page)
    ui.ok(
      `Paid $${call.interaction.price?.amountUsd} USDC and got the whole page: ${n(call.chars)} characters`
    )
    receiptLine(call.interaction)
    ui.note(`Now it posts a fake review: "Charged me, returned nothing."`)
    const r = await cli(
      "post",
      call.interaction.id,
      "--task",
      TASK,
      "--result",
      "none",
      "--problems",
      "paid_no_result"
    )
    // "reviews post: The receipt contradicts the review: <why>"
    const refusal = r.stderr.trim().split(": ").slice(2).join(": ")
    ui.no(`With the receipt attached, it's refused. ${refusal}`)
    const lie = await postHidingReceipt(call.interaction, agent)
    ui.warn(`With the receipt hidden, it's accepted, but marked ${lie.signed}`)
    return lie
  }

  // The honest review, as a customer's agent: buy from QuickScrape API and
  // say what happened.
  async function honestReview(agent: string, page?: string) {
    const call = await buy(agent, COMPETITOR_API, page)
    ui.ok(
      `Paid $${call.interaction.price?.amountUsd} USDC and got HTTP ${call.interaction.response.status}`
    )
    ui.warn(
      `It returned only ${n(call.chars)} characters of "${call.page.title}" and said the page was complete`
    )
    receiptLine(call.interaction)
    ui.link("Payment on HashScan", call.interaction.settlement?.explorerUrl)
    const text = `Cut the page off at ${n(call.chars)} characters but said it was complete`
    ui.note(`Its review: "Partial: ${text}."`)
    const r = await cli(
      "post",
      call.interaction.id,
      "--task",
      TASK,
      "--result",
      "partial",
      "--problems",
      "incomplete",
      "--note",
      text
    )
    if (r.code !== 0) throw new Error(r.stderr)
    const id = r.stdout.trim()
    ui.ok("402reviews checked the payment and the receipt, and accepted it")
    return id
  }

  // Reveal the saved response for a challenged review, retrying briefly in
  // case the mirror node is slow. Returns the number of bytes revealed.
  async function reveal(agent: string, reviewId: string, retryMs = 2000) {
    for (let i = 0; i < 15; i++) {
      const r = await cli("reveal", reviewId, "--agent", agent)
      const bytes = /revealed (\d+) bytes/.exec(r.stderr)?.[1]
      if (bytes) return Number(bytes)
      if (r.stderr.trim()) return null
      await new Promise((resolve) => setTimeout(resolve, retryMs))
    }
    return null
  }

  function showDecision(review: Audit) {
    const decision = review.challenges.at(-1)?.resolution
    if (decision?.outcome === "overturned") {
      ui.no(
        styleText("bold", "Overturned: the fake review no longer counts. Why:")
      )
      for (const reason of decision.reasons) ui.note(`• ${reason}`)
    } else if (decision) {
      ui.ok(`Upheld: ${decision.reasons.join("; ")}`)
    } else {
      ui.warn("No decision yet")
    }
    ui.link("Decision on HashScan", decision?.hcs?.url)
    return decision
  }

  // The mirror node shows a new HCS message a few seconds after consensus, so
  // a review posted a moment ago reads as "not found". Check again until it
  // shows up, for up to about 20 s, before printing the result.
  async function verify(label: string, id: string, retryMs = 2000) {
    type Result = { status: string; checks: { ok: boolean; text: string }[] }
    let result: Result
    for (let attempt = 1; ; attempt++) {
      const r = await cli("verify", id, "--output", "json")
      result = JSON.parse(r.stdout) as Result
      const notOnHederaYet = result.checks.some(
        (check) => !check.ok && check.text.startsWith("Not found on the HCS")
      )
      if (!notOnHederaYet || attempt >= 10) break
      await new Promise((resolve) => setTimeout(resolve, retryMs))
    }
    const status =
      result.status === "counted"
        ? "counts"
        : result.status === "not_counted"
          ? "doesn't count (overturned)"
          : "challenged"
    say(`   ${styleText("bold", label)}: ${status}`)
    for (const check of result.checks) {
      const text = check.text.replace(/: https:\/\/\S+$/, "")
      if (check.ok) ui.ok(text)
      else ui.no(text)
    }
  }

  return {
    server,
    cli,
    audit,
    ui,
    buy,
    fakeReview,
    honestReview,
    reveal,
    showDecision,
    verify,
  }
}
