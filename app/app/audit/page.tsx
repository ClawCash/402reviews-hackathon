import type { Metadata } from "next"
import type { CSSProperties } from "react"
import { ExtLink, SignedBadge, StatusBadge } from "@/components/audit"
import { SiteShell } from "@/components/site-shell"
import { Section } from "@/components/ui"
import {
  apiName,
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
        <Section className="pt-14 pb-8 sm:pt-16">
          <div className="text-center">
            <h1 className="fade-up font-display text-[clamp(34px,5vw,50px)] leading-[1.06] font-medium tracking-[-0.03em]">
              Reviews you can check
            </h1>
            <p
              className="fade-up mx-auto mt-3 max-w-[520px] text-[17px] leading-relaxed text-muted"
              style={{ "--d": "80ms" } as CSSProperties}
            >
              Each review carries the seller&apos;s receipt, recorded on
              Hedera.
            </p>
          </div>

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
          <p className="mt-4 text-center text-[13px] text-muted">
            {t && (
              <>
                On HashScan:{" "}
                <ExtLink href={t.receipts.url}>reviews</ExtLink>
                {" · "}
                <ExtLink href={t.challenges.url}>challenges</ExtLink>
                {" · "}
              </>
            )}
            <a
              href="/seller"
              className="text-ink underline decoration-line underline-offset-4 hover:decoration-ink"
            >
              Seller dashboard
            </a>
          </p>
        </Section>

        <Section className="pb-28">
          <div className="mx-auto max-w-[1000px]">
            <h2 className="mb-3 font-display text-[22px] font-medium tracking-[-0.02em]">
              Latest reviews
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
                        <p className="truncate text-[15px] font-medium">
                          {apiName(r.url) ?? (
                            <span className="font-mono text-[13px] font-normal">
                              {endpointOf(r.url)}
                            </span>
                          )}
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
