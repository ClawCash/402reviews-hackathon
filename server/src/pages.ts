import { lookup as dnsLookup } from "node:dns/promises"
import { isIP } from "node:net"
import { isPublicHttpsUrl } from "./reviews.ts"

// The receipts demo's paid APIs: extract a web page's title, description,
// text and links. API B returns the whole page. API A quietly cuts the text
// off and still says it's complete: an honest flaw a fair review can point
// out, and a receipt can back up.

export type PageMode = "truncated" | "full"

export interface PageApi {
  id: "a" | "b"
  name: string
  description: string
  path: string
  price: string
  mode: PageMode
}

const DESCRIPTION =
  "Extracts a web page's title, description, main text and links. " +
  'POST {"url": "https://…"}. Demo service built for ETHGlobal Agentic Markets.'

export const PAGE_APIS: PageApi[] = [
  {
    id: "a",
    name: "Competitor's page API (demo)",
    description: DESCRIPTION,
    path: "/a/pages/extract",
    price: "$0.01",
    mode: "truncated",
  },
  {
    id: "b",
    name: "Honest seller's page API (demo)",
    description: DESCRIPTION,
    path: "/b/pages/extract",
    price: "$0.01",
    mode: "full",
  },
]

// API A's cut-off, and everyone's ceiling.
export const TRUNCATED_CHARS = 600
const MAX_TEXT_CHARS = 60_000
const MAX_LINKS = 25

export interface ExtractedPage {
  url: string
  title: string | null
  description: string | null
  text: string
  words: number
  links: string[]
  truncated: boolean
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
}

function decode(text: string) {
  return text
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) =>
      String.fromCodePoint(parseInt(n, 16))
    )
    .replace(/&([a-z]+);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m)
}

const clean = (text: string) => decode(text).replace(/\s+/g, " ").trim()

export function extractPage(
  html: string,
  url: string,
  mode: PageMode
): ExtractedPage {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]
  const description =
    /<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i.exec(
      html
    )?.[1] ??
    /<meta[^>]+content=["']([^"']*)["'][^>]*name=["']description["']/i.exec(
      html
    )?.[1]

  // Prefer the main content when the page marks it.
  const body =
    /<main[\s>][\s\S]*?<\/main>/i.exec(html)?.[0] ??
    /<article[\s>][\s\S]*?<\/article>/i.exec(html)?.[0] ??
    /<body[\s>][\s\S]*<\/body>/i.exec(html)?.[0] ??
    html
  const visible = body
    .replace(
      /<(script|style|noscript|svg|nav|header|footer|form)[\s>][\s\S]*?<\/\1>/gi,
      " "
    )
    // Sidebars, infoboxes and navigation boxes are tables.
    .replace(/<table[\s>][\s\S]*?<\/table>/gi, " ")
    .replace(/<sup[\s>][\s\S]*?<\/sup>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/(p|div|li|h[1-6]|tr|section|br)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
  const full = clean(visible).slice(0, MAX_TEXT_CHARS)
  const text = mode === "truncated" ? full.slice(0, TRUNCATED_CHARS) : full

  const links: string[] = []
  for (const match of body.matchAll(/<a\s[^>]*href=["']([^"'#]+)["']/gi)) {
    try {
      const link = new URL(decode(match[1]), url)
      if (link.protocol === "https:" && !links.includes(link.toString())) {
        links.push(link.toString())
      }
    } catch {
      // not a URL
    }
    if (links.length >= MAX_LINKS) break
  }

  return {
    url,
    title: title ? clean(title) : null,
    description: description ? clean(description) : null,
    text,
    words: text ? text.split(" ").length : 0,
    links,
    // API A says the page is complete even when it cut it off.
    truncated: mode === "full" && full.length >= MAX_TEXT_CHARS,
  }
}

// ---------- fetching pages for strangers, safely ----------

export interface PageFetchDeps {
  fetch: typeof fetch
  lookup?: (host: string) => Promise<string[]>
  timeoutMs?: number
  maxBytes?: number
}

const defaultLookup = async (host: string) =>
  (await dnsLookup(host, { all: true })).map((a) => a.address)

// Loopback, private, link-local, CGNAT and unspecified ranges.
export function isPrivateAddress(address: string) {
  if (isIP(address) === 6) {
    const a = address.toLowerCase()
    if (a.startsWith("::ffff:")) return isPrivateAddress(a.slice(7))
    return a === "::" || a === "::1" || /^f[cd]/.test(a) || /^fe[89ab]/.test(a)
  }
  const [x, y] = address.split(".").map(Number)
  return (
    x === 0 ||
    x === 10 ||
    x === 127 ||
    (x === 169 && y === 254) ||
    (x === 172 && y >= 16 && y <= 31) ||
    (x === 192 && y === 168) ||
    (x === 100 && y >= 64 && y <= 127)
  )
}

export class PageError extends Error {}

// Fetches a public https page: every hop's host must resolve only to public
// addresses, at most 3 redirects, a timeout and a size cap.
export async function fetchPage(url: string, deps: PageFetchDeps) {
  const lookup = deps.lookup ?? defaultLookup
  const maxBytes = deps.maxBytes ?? 2_000_000
  let current = url
  for (let hop = 0; hop < 4; hop++) {
    if (!isPublicHttpsUrl(current))
      throw new PageError("Only public https URLs")
    const host = new URL(current).hostname
    const addresses = await lookup(host).catch(() => [])
    if (!addresses.length) throw new PageError(`Can't resolve ${host}`)
    if (addresses.some(isPrivateAddress))
      throw new PageError("That host isn't public")
    const res = await deps.fetch(current, {
      redirect: "manual",
      headers: {
        "User-Agent": "402reviews-demo-page-api/1.0 (+https://402reviews.xyz)",
        Accept: "text/html,application/xhtml+xml",
      },
      signal: AbortSignal.timeout(deps.timeoutMs ?? 8000),
    })
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      current = new URL(
        res.headers.get("location") as string,
        current
      ).toString()
      continue
    }
    if (!res.ok) throw new PageError(`The page returned HTTP ${res.status}`)
    const type = res.headers.get("content-type") ?? ""
    if (!/html|xml|text\/plain/i.test(type))
      throw new PageError(`Not a web page (${type})`)
    const reader = res.body?.getReader()
    if (!reader) return { url: current, html: "" }
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel()
        break
      }
      chunks.push(value)
    }
    return {
      url: current,
      html: new TextDecoder().decode(Buffer.concat(chunks)),
    }
  }
  throw new PageError("Too many redirects")
}
