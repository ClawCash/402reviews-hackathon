import type { Metadata } from "next"
import { ExtLink, SignedBadge, StatusBadge } from "@/components/audit"
import { SiteShell } from "@/components/site-shell"
import { Section } from "@/components/ui"
import {
  endpointOf,
  type ReviewAudit,
  shortAddress,
  when,
} from "@/lib/receipts"
import { sellerApis, sellerReviews } from "@/lib/seller"
import { challenge } from "./actions"
import { AutoRefresh, ChallengeButton } from "./live"

export const dynamic = "force-dynamic"
// A challenge waits for Hedera's mirror node before it returns.
export const maxDuration = 60

export const metadata: Metadata = {
  title: "Scrapper Merch API: seller dashboard | 402reviews",
  robots: { index: false },
}

type Props = { searchParams: Promise<{ challenged?: string; error?: string }> }

const DEFAULT_REASON =
  "We returned the full page with HTTP 200. Here's the receipt we signed for this payment."

export default async function SellerPage({ searchParams }: Props) {
  const { challenged, error } = await searchParams
  const [apis, reviews] = await Promise.all([sellerApis(), sellerReviews()])

  return (
    <SiteShell markdown="# Scrapper Merch API: seller dashboard">
      <AutoRefresh />
      <main>
        <Section className="pt-14 pb-28 sm:pt-16">
          <div className="mx-auto max-w-[860px]">
            <p className="label">Seller dashboard</p>
            <h1 className="mt-2 font-display text-[clamp(28px,4vw,40px)] leading-[1.1] font-medium tracking-[-0.025em]">
              Scrapper Merch API
            </h1>
            <p className="mt-2 text-[15px] text-muted">
              Every paid call to your API gets a receipt signed with your
              receipt key. When a review contradicts what you sent, challenge it
              with that receipt. The evidence decides, on Hedera.
            </p>

            {apis.map((api) => (
              <section key={api.url} className="panel mt-6 p-5 sm:p-6">
                <h2 className="label mb-3">Your API</h2>
                <p className="font-mono text-[14px] break-all">
                  {endpointOf(api.url)}
                </p>
                <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1.5 text-[13px] sm:grid-cols-[150px_1fr]">
                  <dt className="text-muted">Name</dt>
                  <dd>{api.name ?? "–"}</dd>
                  <dt className="text-muted">Price</dt>
                  <dd>{api.price ?? "–"}</dd>
                  <dt className="text-muted">Paid to</dt>
                  <dd className="font-mono">{api.payTo ?? "–"}</dd>
                  <dt className="text-muted">Receipt key</dt>
                  <dd className="font-mono break-all">
                    {api.receiptKey
                      ? `${api.receiptKey} (announced in every 402 response)`
                      : "Not signing receipts"}
                  </dd>
                </dl>
              </section>
            ))}

            {error && (
              <p className="mt-6 rounded-xl border border-bad/30 bg-bad/6 p-4 text-[14px] text-bad">
                {error}
              </p>
            )}
            {challenged && !error && (
              <p className="mt-6 rounded-xl border border-ok/30 bg-ok/6 p-4 text-[14px]">
                Challenge posted on Hedera with your signed receipt. The
                reviewer now has to submit proof of what they received.
              </p>
            )}

            <h2 className="mt-10 mb-3 font-display text-[22px] font-medium tracking-[-0.02em]">
              Reviews of your API
            </h2>
            {reviews === null ? (
              <p className="rounded-xl border border-line p-8 text-center text-[15px] text-muted">
                The receipts API is unavailable right now.
              </p>
            ) : reviews.length === 0 ? (
              <p className="rounded-xl border border-line p-8 text-center text-[15px] text-muted">
                No reviews yet. This page updates by itself.
              </p>
            ) : (
              <ul className="grid gap-4">
                {reviews.map((review) => (
                  <ReviewRow key={review.id} review={review} />
                ))}
              </ul>
            )}
          </div>
        </Section>
      </main>
    </SiteShell>
  )
}

function ReviewRow({ review }: { review: ReviewAudit }) {
  const c = review.claim
  const last = review.challenges.at(-1)
  const negative = c.result === "none" || (c.problems ?? []).length > 0
  return (
    <li className="panel p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={review.status} />
          <SignedBadge signed={review.signed} />
        </div>
        <a
          href={`/audit/${review.id}`}
          className="text-[13px] text-muted underline decoration-line underline-offset-4 hover:text-ink"
        >
          Audit page
        </a>
      </div>
      <p className="mt-3 text-[15px]">
        <span className="font-medium">
          {c.result === "none" ? "Nothing returned" : `Result: ${c.result}`}
        </span>
        {(c.problems ?? []).length > 0 && (
          <span className="text-bad">
            {" "}
            · {c.problems?.join(", ").replaceAll("_", " ")}
          </span>
        )}
        {c.note && <span className="text-muted"> · “{c.note}”</span>}
      </p>
      <p className="mt-1 text-[13px] text-muted">
        From agent {shortAddress(review.reviewer)} (account{" "}
        {review.payment.payer}) · {when(review.created_at)} · payment{" "}
        <ExtLink href={review.payment.url}>{review.payment.tx}</ExtLink>
      </p>

      <div className="mt-4 border-t border-line pt-4">
        {last && !last.resolution ? (
          <p className="text-[14px]">
            <span className="font-medium">Challenged.</span>{" "}
            <span className="text-muted">
              Waiting for the reviewer to submit proof (deadline{" "}
              {when(last.deadline)}).
            </span>{" "}
            {last.url && (
              <ExtLink href={last.url}>Challenge on HashScan</ExtLink>
            )}
          </p>
        ) : last?.resolution ? (
          <div className="text-[14px]">
            <p
              className={
                last.resolution.outcome === "overturned"
                  ? "font-medium text-ok"
                  : "font-medium"
              }
            >
              {last.resolution.outcome === "overturned"
                ? "Challenge won: the review no longer counts"
                : "Challenge lost: the evidence backs the review"}
            </p>
            <ul className="mt-1 list-disc pl-4 text-muted">
              {last.resolution.reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
            {last.resolution.hcs && (
              <p className="mt-1">
                <ExtLink href={last.resolution.hcs.url}>
                  Decision on HashScan
                </ExtLink>
              </p>
            )}
          </div>
        ) : (
          <form action={challenge} className="grid gap-3">
            <input type="hidden" name="review" value={review.id} />
            <label className="grid gap-1.5 text-[13px] text-muted">
              {negative
                ? "Wrong? Challenge it with the receipt you signed for this call:"
                : "Challenge this review:"}
              <textarea
                name="reason"
                defaultValue={DEFAULT_REASON}
                rows={2}
                maxLength={500}
                className="rounded-lg border border-line p-2.5 text-[14px] text-ink"
              />
            </label>
            <div>
              <ChallengeButton />
            </div>
          </form>
        )}
      </div>
    </li>
  )
}
