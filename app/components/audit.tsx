import { ArrowUpRight, Check, Clock, X } from "lucide-react"
import type { ReactNode } from "react"
import type { Status } from "@/lib/receipts"

const STATUS: Record<Status, { label: string; className: string }> = {
  counted: { label: "Counts", className: "border-ok/30 bg-ok/8 text-ok" },
  challenged: {
    label: "Challenged",
    className: "border-amber-600/30 bg-amber-500/10 text-amber-700",
  },
  not_counted: {
    label: "Doesn't count",
    className: "border-bad/30 bg-bad/8 text-bad",
  },
}

export function StatusBadge({ status }: { status: Status }) {
  const s = STATUS[status]
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[12px] font-medium ${s.className}`}
    >
      {s.label}
    </span>
  )
}

export function SignedBadge({ signed }: { signed: "signed" | "unsigned" }) {
  return signed === "signed" ? (
    <span className="inline-flex items-center gap-1 rounded-full border border-line px-2.5 py-0.5 text-[12px] text-ink">
      <Check className="size-3.5 text-ok" strokeWidth={2.5} />
      Seller-signed receipt
    </span>
  ) : (
    <span className="inline-flex items-center rounded-full border border-line px-2.5 py-0.5 text-[12px] text-muted">
      Unsigned
    </span>
  )
}

// One pass/fail line of a check.
export function CheckRow({
  ok,
  pending,
  children,
}: {
  ok: boolean
  pending?: boolean
  children: ReactNode
}) {
  return (
    <li className="flex gap-2.5 text-[14px] leading-relaxed">
      <span
        className={`mt-[3px] grid size-[18px] shrink-0 place-items-center rounded-full ${
          pending
            ? "bg-paper text-muted"
            : ok
              ? "bg-ok/10 text-ok"
              : "bg-bad/10 text-bad"
        }`}
      >
        {pending ? (
          <Clock className="size-3" strokeWidth={2.5} />
        ) : ok ? (
          <Check className="size-3" strokeWidth={3} />
        ) : (
          <X className="size-3" strokeWidth={3} />
        )}
      </span>
      <span className="min-w-0">{children}</span>
    </li>
  )
}

export function Card({
  title,
  aside,
  children,
}: {
  title: string
  aside?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="panel p-5 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="label">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  )
}

// Label/value rows; values are monospace and wrap anywhere.
export function Fields({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-2.5 text-[13px] sm:grid-cols-[150px_1fr]">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted">{label}</dt>
          <dd className="min-w-0 font-mono break-all text-ink">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

export function ExtLink({
  href,
  children,
}: {
  href: string
  children: ReactNode
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-0.5 text-ink underline decoration-line underline-offset-4 hover:decoration-ink"
    >
      {children}
      <ArrowUpRight className="size-3.5 shrink-0" />
    </a>
  )
}
