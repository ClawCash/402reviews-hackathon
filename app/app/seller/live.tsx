"use client"

import { useRouter } from "next/navigation"
import { useEffect } from "react"
import { useFormStatus } from "react-dom"

// Keeps the dashboard current while the demo runs: new reviews and
// challenge outcomes appear without a reload.
export function AutoRefresh({ everyMs = 4000 }: { everyMs?: number }) {
  const router = useRouter()
  useEffect(() => {
    const timer = setInterval(() => router.refresh(), everyMs)
    return () => clearInterval(timer)
  }, [router, everyMs])
  return null
}

export function ChallengeButton() {
  const { pending } = useFormStatus()
  return (
    <button
      type="submit"
      disabled={pending}
      className="press rounded-full bg-ink px-4 py-2 text-[13px] font-medium text-white disabled:opacity-60"
    >
      {pending
        ? "Posting the challenge to Hedera…"
        : "Challenge with our receipt"}
    </button>
  )
}
