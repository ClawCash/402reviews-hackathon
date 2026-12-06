// A customer's agent, the usual case: it buys one call from
// QuickScrape API, which cuts the page short, and leaves an honest review
// backed by the seller's signed receipt. The review goes on Hedera.
//
//   npm run demo:honest-agent -- [--server <url>] [--agent a] [--site <url>]
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"
import { DEFAULT_SITE, DEMO_PAGE, type DemoDeps, kit } from "./kit.ts"

export async function runHonestAgent(
  options: {
    server: string
    agent: string
    site: string
    page?: string
    // Wait between checks while the mirror node catches up.
    retryMs?: number
  },
  deps: DemoDeps,
  say: (text: string) => void
) {
  const k = kit(options.server, deps, say)
  const { ui } = k
  const site = options.site.replace(/\/$/, "")

  ui.title("A customer's agent")
  say("   It needs a web page extracted, and tries QuickScrape API.")

  ui.step(1, "It buys one call and reviews it honestly")
  const id = await k.honestReview(options.agent, options.page)
  const review = await k.audit(id)
  if (review.hcs) ui.ok("Recorded on Hedera, so nobody can change it later")
  ui.link("Audit page", `${site}/audit/${id}`)
  ui.link("On HashScan", review.hcs?.url)

  ui.step(2, "Anyone can check it against Hedera, without trusting 402reviews")
  await k.verify("The review", id, options.retryMs)
  return { review: id }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { values } = parseArgs({
    options: {
      server: {
        type: "string",
        default: process.env.RECEIPTS_SERVER ?? "http://localhost:8787",
      },
      agent: { type: "string", default: "a" },
      site: { type: "string", default: process.env.AUDIT_SITE ?? DEFAULT_SITE },
      page: { type: "string", default: DEMO_PAGE },
    },
  })
  const { hederaReputation } = await import("../../cli/src/reputation.ts")
  await runHonestAgent(
    {
      server: values.server!,
      agent: values.agent!,
      site: values.site!,
      page: values.page,
    },
    { fetch, env: process.env, reputation: hederaReputation() },
    (text) => console.log(text)
  )
}
