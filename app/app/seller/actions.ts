"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { challengeWithReceipt } from "@/lib/seller"

export async function challenge(formData: FormData) {
  const id = String(formData.get("review") ?? "")
  const reason =
    String(formData.get("reason") ?? "").trim() ||
    "We returned the full response with HTTP 200. Here's the receipt we signed."
  if (!/^rr_[0-9a-f-]{36}$/.test(id)) redirect("/seller?error=Unknown+review")
  const error = await challengeWithReceipt(id, reason.slice(0, 500))
  revalidatePath("/seller")
  redirect(
    error
      ? `/seller?error=${encodeURIComponent(error)}`
      : `/seller?challenged=${id}`
  )
}
