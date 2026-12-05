// QuickScrape's agent (the competitor), for a live demo next to the seller's dashboard.
//
//   1. Buys one call from Scrapper Merch API and posts a fake review,
//      "charged me, returned nothing", hiding the receipt.
//   2. Waits. The presenter opens the seller's dashboard (/seller) and clicks
//      Challenge.
//   3. The challenge arrives here: the agent is told to submit proof, and on
//      Enter its CLI reveals the response it actually received.
//   4. Shows the verdict, which is also on the audit page and on Hedera.
//
//   npm run demo:bad-agent -- [--server <url>] [--agent b] [--site <url>] [--yes]
import { createInterface } from "node:readline/promises"
import { pathToFileURL } from "node:url"
import { parseArgs, styleText } from "node:util"
import { loadAgent } from "../../cli/src/agent.ts"
import {
  type Audit,
  DEFAULT_SITE,
  DEMO_PAGE,
  type DemoDeps,
  kit,
  n,
} from "./kit.ts"

export async function runBadAgent(
  options: {
    server: string
    agent: string
    site: string
    page?: string
    // Seconds between checks for a challenge, and how long to wait in total.
    pollMs?: number
    waitMs?: number
    retryMs?: number
    // Asks before revealing; resolves when the presenter says go.
    confirm?: (question: string) => Promise<void>
  },
  deps: DemoDeps,
  say: (text: string) => void
) {
  const k = kit(options.server, deps, say)
  const { ui } = k
  const site = options.site.replace(/\/$/, "")

  ui.title("QuickScrape's agent (a competitor)")
  say(
    "   It wants to pull customers away from Scrapper Merch API with a fake review."
  )

  ui.step(1, "It buys one call from Scrapper Merch API")
  const lie = await k.fakeReview(options.agent, options.page)
  ui.link("Audit page", `${site}/audit/${lie.id}`)
  ui.link("On HashScan", lie.hcs?.url)

  ui.step(2, "Waiting to see if anyone challenges the review")
  ui.note(`The seller can challenge it from its dashboard: ${site}/seller`)
  const address = loadAgent(options.agent, deps.env).account.address
  const deadline = Date.now() + (options.waitMs ?? 30 * 60_000)
  let challenge: Audit["challenges"][number] | undefined
  while (!challenge) {
    if (Date.now() > deadline) {
      ui.warn("Nobody challenged it. The fake review still counts, for now.")
      return { lie: lie.id, outcome: null }
    }
    const res = await deps.fetch(
      `${k.server}/receipts/challenges?open=1&reviewer=${address}`
    )
    const { challenges } = (await res.json()) as {
      challenges: { review: string }[]
    }
    if (challenges.some((c) => c.review === lie.id)) {
      challenge = (await k.audit(lie.id)).challenges.at(-1)
      break
    }
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 3000))
  }
  if (!challenge) throw new Error("The challenge disappeared")

  ui.step(3, "Challenged!")
  ui.warn(
    `The seller (${challenge.challenger}) challenged the review: "${challenge.reason}"`
  )
  if (challenge.evidence) {
    ui.warn("It attached the receipt it signed for this payment")
  }
  ui.note(
    `To keep the review, the agent must submit proof: the response it received. Deadline ${new Date(challenge.deadline).toLocaleTimeString("en-GB")}.`
  )
  ui.link("Challenge on HashScan", challenge.url)
  await options.confirm?.(
    `   ${styleText("bold", "Press Enter to submit proof")} (the saved response goes only to the resolver) `
  )
  const bytes = await k.reveal(options.agent, lie.id, options.retryMs)
  if (bytes !== null) {
    ui.ok(`Submitted the saved response: ${n(bytes)} bytes`)
  } else {
    ui.warn("Couldn't submit the response")
  }

  ui.step(4, "The verdict")
  const decision = k.showDecision(await k.audit(lie.id))
  ui.link("Audit page", `${site}/audit/${lie.id}`)
  return { lie: lie.id, outcome: decision?.outcome ?? null }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { values } = parseArgs({
    options: {
      server: {
        type: "string",
        default: process.env.RECEIPTS_SERVER ?? "http://localhost:8787",
      },
      agent: { type: "string", default: "b" },
      site: { type: "string", default: process.env.AUDIT_SITE ?? DEFAULT_SITE },
      page: { type: "string", default: DEMO_PAGE },
      yes: { type: "boolean", default: false },
    },
  })
  const { hederaReputation } = await import("../../cli/src/reputation.ts")
  const interactive = process.stdin.isTTY && !values.yes
  await runBadAgent(
    {
      server: values.server!,
      agent: values.agent!,
      site: values.site!,
      page: values.page,
      confirm: interactive
        ? async (question) => {
            const rl = createInterface({
              input: process.stdin,
              output: process.stdout,
            })
            await rl.question(question)
            rl.close()
          }
        : undefined,
    },
    { fetch, env: process.env, reputation: hederaReputation() },
    (text) => console.log(text)
  )
}
