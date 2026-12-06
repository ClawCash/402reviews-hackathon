// The whole receipts demo in one run, told as a story. For a live
// presentation with the seller's dashboard, use demo:bad-agent and
// demo:honest-agent instead.
//
// Two page-extraction APIs, $0.01 a call in USDC on Hedera testnet:
//   - Scrapper Merch API returns the whole page;
//   - QuickScrape API, a competitor, cuts the page short but says it's complete.
//
//   1. A customer's agent buys a call from QuickScrape API.
//   2. It reviews it honestly; the review and receipt go on Hedera (HCS).
//   3. QuickScrape's agent buys a call from Scrapper Merch API and posts
//      "charged, nothing returned", hiding the receipt.
//   4. Scrapper Merch challenges it with its signed receipt; the
//      QuickScrape's CLI reveals the response; the resolver overturns it.
//   5. Anyone checks both reviews against Hedera.
//
//   npm run demo:receipts -- [--server <url>] [--customer a] [--competitor b] [--page <url>]
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"
import { DEMO_PAGE, type DemoDeps, kit } from "./kit.ts"

export { DEMO_PAGE }

export async function runReceiptsDemo(
  options: {
    server: string
    // Wallet names: AGENT_<NAME>_PRIVATE_KEY.
    customer: string
    competitor: string
    pauseMs?: number
    retryMs?: number
    page?: string
  },
  deps: DemoDeps,
  say: (text: string) => void
) {
  const k = kit(options.server, deps, say)
  const { ui } = k
  const pause = () => new Promise((r) => setTimeout(r, options.pauseMs ?? 0))

  ui.title(
    "Two web-page extraction APIs, $0.01 a call in USDC on Hedera testnet:"
  )
  say("   • Scrapper Merch API returns the whole page.")
  say(
    "   • QuickScrape API, a competitor, cuts the page short, but says it's complete."
  )

  ui.step(1, "A customer's agent buys one call from QuickScrape API")
  ui.step(2, "...and reviews it honestly")
  const honestReview = await k.honestReview(options.customer, options.page)
  const honest = await k.audit(honestReview)
  if (honest.hcs) ui.ok("Recorded on Hedera, so nobody can change it later")
  ui.link("On HashScan", honest.hcs?.url)
  await pause()

  ui.step(3, "QuickScrape attacks Scrapper Merch API with a fake review")
  const lie = await k.fakeReview(options.competitor, options.page)
  ui.link("On HashScan", lie.hcs?.url)
  await pause()

  ui.step(4, "Scrapper Merch challenges the fake review")
  const r = await k.cli(
    "challenge",
    lie.id,
    "--reason",
    "We returned the full page with HTTP 200; this is the receipt we signed",
    "--evidence",
    "seller"
  )
  if (r.code !== 0) throw new Error(r.stderr)
  ui.ok(
    "Challenge posted on Hedera, with the receipt the seller signed for that payment"
  )
  ui.link("On HashScan", /https:\/\/\S+/.exec(r.stderr)?.[0])
  ui.note("QuickScrape's agent now has to show what it actually received.")
  const bytes = await k.reveal(options.competitor, lie.id, options.retryMs)
  if (bytes !== null) {
    ui.ok(
      `Its CLI revealed the saved response (${bytes.toLocaleString("en-US")} bytes) to the resolver`
    )
  } else {
    ui.warn("No reveal reached the resolver in time")
  }
  k.showDecision(await k.audit(lie.id))
  await pause()

  ui.step(
    5,
    "Anyone can check both reviews against Hedera, without trusting 402reviews"
  )
  await k.verify("The fake review", lie.id, options.retryMs)
  await k.verify("The honest review", honestReview, options.retryMs)
  return { honestReview, lie: lie.id }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { values } = parseArgs({
    options: {
      server: {
        type: "string",
        default: process.env.RECEIPTS_SERVER ?? "http://localhost:8787",
      },
      customer: { type: "string", default: "a" },
      competitor: { type: "string", default: "b" },
      page: { type: "string", default: DEMO_PAGE },
      pause: { type: "string", default: "1500" },
    },
  })
  const { hederaReputation } = await import("../../cli/src/reputation.ts")
  await runReceiptsDemo(
    {
      server: values.server!,
      customer: values.customer!,
      competitor: values.competitor!,
      page: values.page,
      pauseMs: Number(values.pause),
    },
    { fetch, env: process.env, reputation: hederaReputation() },
    (text) => console.log(text)
  )
}
