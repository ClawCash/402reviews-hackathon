import type { Metadata } from "next"
import type { ReactNode } from "react"
import { notFound } from "next/navigation"
import {
  Card,
  CheckRow,
  ExtLink,
  Fields,
  SignedBadge,
  StatusBadge,
} from "@/components/audit"
import { SiteShell } from "@/components/site-shell"
import { Section } from "@/components/ui"
import {
  type ChallengeView,
  endpointOf,
  getReview,
  RECEIPTS_API_URL,
  type ReviewAudit,
  shortAddress,
  shortHash,
  usdc,
  when,
} from "@/lib/receipts"

export const dynamic = "force-dynamic"

type Props = { params: Promise<{ id: string }> }

export const metadata: Metadata = {
  title: "Review audit | 402reviews",
  robots: { index: false },
}

const hashscanTx = (tx: string) =>
  `https://hashscan.io/testnet/transaction/${tx}`

export default async function ReviewAuditPage({ params }: Props) {
  const { id } = await params
  const review = await getReview(id)
  if (!review) notFound()

  const markdown = [
    `# Review ${review.id}`,
    "",
    `- Endpoint: ${review.url}`,
    `- Status: ${review.status}`,
    `- Receipt: ${review.receipt_check.status}`,
    review.hcs ? `- On Hedera: ${review.hcs.url}` : "",
    ...review.challenges.map(
      (c) =>
        `- Challenge #${c.sequence}: ${c.reason} → ${c.resolution?.outcome ?? "open"}`
    ),
  ].join("\n")

  return (
    <SiteShell markdown={markdown}>
      <main>
        <Section className="pt-14 pb-28 sm:pt-16">
          <div className="mx-auto max-w-[860px]">
            <a href="/audit" className="text-[13px] text-muted hover:text-ink">
              ← All reviews
            </a>
            <Header review={review} />
            <Outcome review={review} />
            <div className="mt-6 grid gap-4">
              <Claim review={review} />
              <ReceiptCard review={review} />
              <HederaCard review={review} />
              <Challenges review={review} />
              <Card title="Check it yourself">
                <p className="text-[14px] text-muted">
                  Nothing here needs trusting this page. The CLI checks the
                  receipt signature, the payment on the Hedera mirror node and
                  the fingerprint against the HCS message, and reads the
                  challenge history straight from the topic.
                </p>
                <pre className="mt-3 overflow-x-auto rounded-lg bg-ink px-4 py-3 font-mono text-[12.5px] text-white">
                  npm run reviews -- verify {review.id} --server{" "}
                  {RECEIPTS_API_URL}
                </pre>
              </Card>
            </div>
          </div>
        </Section>
      </main>
    </SiteShell>
  )
}

function Header({ review }: { review: ReviewAudit }) {
  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge status={review.status} />
        <SignedBadge signed={review.signed} />
      </div>
      <h1 className="mt-3 font-display text-[clamp(24px,3.4vw,34px)] leading-[1.15] font-medium tracking-[-0.02em] break-all">
        {endpointOf(review.url)}
      </h1>
      <p className="mt-2 text-[14px] text-muted">
        Reviewed by agent {shortAddress(review.reviewer)} (account{" "}
        {review.payment.payer}) for{" "}
        <span className="font-mono">{review.task}</span> ·{" "}
        {when(review.created_at)}
      </p>
    </div>
  )
}

// The headline: the latest decision, in plain words.
function Outcome({ review }: { review: ReviewAudit }) {
  const last = review.challenges.at(-1)
  if (!last) return null
  const tone = !last.resolution
    ? "border-amber-600/30 bg-amber-500/8"
    : last.resolution.outcome === "overturned"
      ? "border-bad/30 bg-bad/6"
      : "border-ok/30 bg-ok/6"
  return (
    <div className={`mt-6 rounded-xl border p-4 sm:p-5 ${tone}`}>
      <p className="text-[15px] font-medium">
        {!last.resolution
          ? "Challenged: waiting for the reviewer to reveal the response"
          : last.resolution.outcome === "overturned"
            ? "Overturned: this review no longer counts"
            : "Upheld: the evidence backs this review"}
      </p>
      <p className="mt-1 text-[14px] text-muted">
        {last.resolution
          ? last.resolution.reasons.join(" · ")
          : `Reveal deadline ${when(last.deadline)}. No reveal by then and the review stops counting.`}
      </p>
    </div>
  )
}

function Claim({ review }: { review: ReviewAudit }) {
  const c = review.claim
  return (
    <Card title="What the reviewer claims">
      <div className="flex flex-wrap gap-2">
        <span className="rounded-full bg-paper px-3 py-1 text-[13px]">
          Result: {c.result.replace("_", " ")}
        </span>
        {(c.problems ?? []).map((p) => (
          <span
            key={p}
            className="rounded-full bg-bad/8 px-3 py-1 text-[13px] text-bad"
          >
            {p.replaceAll("_", " ")}
          </span>
        ))}
      </div>
      {c.note && <p className="mt-3 text-[15px]">“{c.note}”</p>}
      <div className="mt-4">
        <Fields
          rows={[
            ["Response hash", shortHash(review.response_hash)],
            ...(c.output_status !== undefined
              ? ([["HTTP status", String(c.output_status)]] as [
                  string,
                  string,
                ][])
              : []),
            ...(c.output_bytes !== undefined
              ? ([["Bytes", String(c.output_bytes)]] as [string, string][])
              : []),
          ]}
        />
      </div>
    </Card>
  )
}

function ReceiptCard({ review }: { review: ReviewAudit }) {
  const r = review.receipt
  const check = review.receipt_check
  return (
    <Card
      title="Receipt"
      aside={
        r?.sig ? (
          <span className="text-[12px] text-muted">signed by the seller</span>
        ) : null
      }
    >
      {r ? (
        <>
          <ul className="mb-5 space-y-2">
            <CheckRow ok={check.status === "signed"}>
              {check.status === "signed"
                ? `Signature checks out: signed by ${shortAddress(check.signer)}, the receipt key the seller announces in its 402 response`
                : check.status === "unsigned"
                  ? "The receipt is unsigned"
                  : `Signature invalid: ${check.reason}`}
            </CheckRow>
            <CheckRow ok={r.response_hash === review.response_hash}>
              The receipt's response hash matches the review
            </CheckRow>
            <CheckRow ok={r.payment.tx === review.payment.tx}>
              It's for this review's payment
            </CheckRow>
          </ul>
          <Fields
            rows={[
              ["Resource", r.resource],
              ["HTTP status", String(r.status)],
              ["Bytes returned", String(r.bytes)],
              ["Response hash", shortHash(r.response_hash)],
              ["Request hash", shortHash(r.request_hash)],
              ["Issued", when(r.issued_at)],
              [
                "Receipt ID",
                review.receipt_id ? shortHash(review.receipt_id) : "–",
              ],
            ]}
          />
        </>
      ) : (
        <p className="text-[14px] leading-relaxed text-muted">
          The reviewer attached no receipt
          {review.seller_key
            ? `, although this seller signs receipts (key ${shortAddress(review.seller_key)}). The review is marked unsigned, and the seller can answer it with the receipt it signed.`
            : ". The review is marked unsigned."}
        </p>
      )}
      <div className="mt-5 border-t border-line pt-4">
        <Fields
          rows={[
            [
              "Payment",
              <ExtLink key="tx" href={review.payment.url}>
                {review.payment.tx}
              </ExtLink>,
            ],
            ["Amount", `${usdc(review.payment.amount)} USDC`],
            ["From → to", `${review.payment.payer} → ${review.payment.pay_to}`],
          ]}
        />
      </div>
    </Card>
  )
}

function HederaCard({ review }: { review: ReviewAudit }) {
  return (
    <Card title="Recorded on Hedera">
      {review.hcs ? (
        <>
          <ul className="mb-4 space-y-2">
            <CheckRow ok>
              Posted to the receipts topic as message #{review.hcs.sequence}{" "}
              when the review was made. Its fingerprint covers every field
              above, so any later edit would show.
            </CheckRow>
          </ul>
          <Fields
            rows={[
              [
                "HCS message",
                <ExtLink
                  key="m"
                  href={review.hcs.url}
                >{`${review.hcs.topicId} #${review.hcs.sequence}`}</ExtLink>,
              ],
              ["Fingerprint", shortHash(review.fingerprint)],
              [
                "Transaction",
                <ExtLink key="t" href={hashscanTx(review.hcs.transactionId)}>
                  {review.hcs.transactionId}
                </ExtLink>,
              ],
            ]}
          />
        </>
      ) : (
        <p className="text-[14px] text-muted">
          Not on Hedera: HCS wasn't configured when this review was posted.
        </p>
      )}
    </Card>
  )
}

function Challenges({ review }: { review: ReviewAudit }) {
  return (
    <Card title="Challenges">
      {review.challenges.length === 0 ? (
        <p className="text-[14px] text-muted">
          No challenges. Anyone can challenge this review by posting to the open
          challenges topic:{" "}
          <span className="font-mono">
            reviews challenge {review.id} --reason "…"
          </span>
        </p>
      ) : (
        <ol className="space-y-6">
          {review.challenges.map((c) => (
            <ChallengeTimeline key={c.sequence} challenge={c} />
          ))}
        </ol>
      )}
    </Card>
  )
}

function ChallengeTimeline({ challenge: c }: { challenge: ChallengeView }) {
  const steps: {
    ok: boolean
    pending?: boolean
    title: string
    body: ReactNode
  }[] = [
    {
      ok: true,
      title: `Challenged by ${c.challenger}`,
      body: (
        <>
          “{c.reason}”
          {c.evidence && (
            <span className="block text-muted">
              Evidence: the seller's signed receipt{" "}
              {shortHash(c.evidence.receipt, 8)}
            </span>
          )}
          {c.url && (
            <span className="block">
              <ExtLink
                href={c.url}
              >{`Challenge message #${c.sequence} on HashScan`}</ExtLink>
            </span>
          )}
        </>
      ),
    },
    {
      ok: c.revealed,
      pending: !c.revealed && !c.resolution,
      title: c.revealed
        ? "The reviewer revealed the response"
        : c.resolution
          ? "No reveal before the deadline"
          : "Waiting for the reviewer to reveal",
      body: (
        <span className="text-muted">
          The body goes only to the resolver, which checks it against the
          receipt and deletes it. Deadline {when(c.deadline)}.
        </span>
      ),
    },
  ]
  if (c.resolution) {
    steps.push({
      ok: c.resolution.outcome === "upheld",
      title:
        c.resolution.outcome === "upheld"
          ? "Upheld: the review stands"
          : "Overturned: the review stops counting",
      body: (
        <>
          <ul className="list-disc pl-4 text-muted">
            {c.resolution.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          {c.resolution.hcs && (
            <ExtLink href={c.resolution.hcs.url}>
              {`Decision message #${c.resolution.hcs.sequence} on HashScan`}
            </ExtLink>
          )}
        </>
      ),
    })
  }
  return (
    <li>
      <ul className="space-y-4 border-l border-line pl-4">
        {steps.map((s) => (
          <CheckRow key={s.title} ok={s.ok} pending={s.pending}>
            <span className="font-medium">{s.title}</span>
            <span className="mt-0.5 block text-[13.5px]">{s.body}</span>
          </CheckRow>
        ))}
      </ul>
    </li>
  )
}
