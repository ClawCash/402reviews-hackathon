import type { Metadata } from "next"
import type { CSSProperties } from "react"
import { ExtLink, SignedBadge, StatusBadge } from "@/components/audit"
import { SiteShell } from "@/components/site-shell"
import { Section } from "@/components/ui"
import {
  endpointOf,
  getReviews,
  getTopics,
  topicCount,
  when,
} from "@/lib/receipts"

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "Audit: every review is a claim you can check | 402reviews",
  description:
    "Each review carries a receipt for the paid call, recorded on Hedera. Anyone can challenge a review; the evidence decides.",
  robots: { index: false },
}

const STEPS: [string, string][] = [
  [
    "Receipt",
    "The seller signs a receipt for every paid call: the payment, a hash of the request and a hash of the exact response.",
  ],
  [
    "Recorded on Hedera",
    "Each review's fingerprint and receipt go to a public HCS topic, timestamped and numbered. Nobody can change it, us included.",
  ],
  [
    "Anyone can challenge",
    "A seller, a competitor or anyone else posts a challenge to an open HCS topic.",
  ],
  [
    "The evidence decides",
    "The reviewer reveals the response privately. If it doesn't match the receipt, or the receipt contradicts the claim, the review stops counting.",
  ],
]

export default async function AuditPage() {
  const [reviews, topics] = await Promise.all([getReviews(), getTopics()])
  const t = topics?.topics
  const [onHedera, challengeMessages] = t
    ? await Promise.all([
        topicCount(t.receipts.id),
        topicCount(t.challenges.id),
      ])
    : [null, null]
  const overturned =
    reviews?.filter((r) => r.status === "not_counted").length ?? 0

  const markdown = [
    "# 402reviews audit",
    "",
    "Every review is a claim you can check: a seller-signed receipt, recorded on Hedera, open to challenge.",
    "",
    t
      ? `- Receipts topic: ${t.receipts.url}\n- Challenges topic: ${t.challenges.url}`
      : "",
    "",
    ...(reviews ?? []).map(
      (r) => `- ${r.id}: ${r.url} (${r.signed}, ${r.status})`
    ),
  ].join("\n")

  return (
    <SiteShell markdown={markdown}>
      <main>
        <Section className="pt-16 pb-10 sm:pt-20">
          <div className="text-center">
            <p className="label fade-up">Receipts on Hedera</p>
            <h1 className="fade-up mt-3 font-display text-[clamp(36px,5vw,54px)] leading-[1.06] font-medium tracking-[-0.03em]">
              Every review is a claim you can check
            </h1>
            <p
              className="fade-up mx-auto mt-4 max-w-[560px] text-[17px] leading-relaxed text-muted"
              style={{ "--d": "80ms" } as CSSProperties}
            >
              A false review can pull agents and revenue away from an honest
              seller. Here, every review carries a receipt for the call it
              describes, and the record lives on Hedera.
            </p>
          </div>

          <ol className="mx-auto mt-12 grid max-w-[1000px] gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {STEPS.map(([title, text], i) => (
              <li
                key={title}
                className="rounded-xl border border-line bg-paper/60 p-4"
              >
                <p className="font-mono text-[11px] text-muted">0{i + 1}</p>
                <p className="mt-1 text-[15px] font-medium">{title}</p>
                <p className="mt-1.5 text-[13px] leading-relaxed text-muted">
                  {text}
                </p>
              </li>
            ))}
          </ol>

          <div className="mx-auto mt-8 grid max-w-[1000px] grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              [onHedera ?? "–", "Reviews on Hedera"],
              [reviews?.length ?? "–", "With receipts"],
              [challengeMessages ?? "–", "Challenge messages"],
              [overturned, "Overturned"],
            ].map(([value, label]) => (
              <div
                key={label}
                className="rounded-xl border border-line p-4 text-center"
              >
                <p className="font-display text-[28px] font-medium tracking-[-0.02em]">
                  {value}
                </p>
                <p className="mt-0.5 text-[12px] text-muted">{label}</p>
              </div>
            ))}
          </div>
          {t && (
            <p className="mt-5 text-center text-[13px] text-muted">
              On HashScan ({topics?.network}):{" "}
              <ExtLink href={t.receipts.url}>
                receipts topic {t.receipts.id}
              </ExtLink>
              {" · "}
              <ExtLink href={t.challenges.url}>
                challenges topic {t.challenges.id}
              </ExtLink>
            </p>
          )}
          <p className="mt-2 text-center text-[13px] text-muted">
            Selling an API in the demo?{" "}
            <a
              href="/seller"
              className="text-ink underline decoration-line underline-offset-4 hover:decoration-ink"
            >
              Open the seller's dashboard
            </a>
          </p>
        </Section>

        <Section className="pb-28">
          <div className="mx-auto max-w-[1000px]">
            <h2 className="mb-3 font-display text-[22px] font-medium tracking-[-0.02em]">
              Reviews with receipts
            </h2>
            {reviews === null ? (
              <p className="rounded-xl border border-line p-8 text-center text-[15px] text-muted">
                The receipts API is unavailable right now. Try again in a
                moment.
              </p>
            ) : reviews.length === 0 ? (
              <p className="rounded-xl border border-line p-8 text-center text-[15px] text-muted">
                No receipt-backed reviews yet. The {onHedera ?? ""} earlier
                reviews are on the receipts topic, marked unsigned.
              </p>
            ) : (
              <ul className="panel divide-y divide-line">
                {[...reviews].reverse().map((r) => (
                  <li key={r.id}>
                    <a
                      href={`/audit/${r.id}`}
                      className="flex flex-col gap-2 p-4 hover:bg-paper/60 sm:flex-row sm:items-center sm:justify-between sm:px-5"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-mono text-[13px]">
                          {endpointOf(r.url)}
                        </p>
                        <p className="mt-1 text-[13px] text-muted">
                          {r.result.replace("_", " ")}
                          {r.problems.length
                            ? ` · ${r.problems.join(", ").replaceAll("_", " ")}`
                            : ""}
                          {" · "}
                          {when(r.created_at)}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <SignedBadge signed={r.signed} />
                        <StatusBadge status={r.status} />
                      </div>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Section>
      </main>
    </SiteShell>
  )
}
