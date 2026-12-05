import assert from "node:assert/strict"
import { test } from "node:test"
import {
  extractPage,
  fetchPage,
  isPrivateAddress,
  TRUNCATED_CHARS,
} from "../server/src/pages.ts"
import { ARTICLE } from "./helpers/pages.mjs"

test("extracts title, description, main text and https links", () => {
  const page = extractPage(ARTICLE, "https://news.example/article", "full")
  assert.equal(page.title, "Paying agents & their APIs")
  assert.equal(page.description, "How agents buy API calls")
  assert.match(page.text, /^Paying agents Agents pay for data\./)
  assert.doesNotMatch(page.text, /tracking|Menu|Sidebar junk|Footer|\[1\]/)
  assert.deepEqual(page.links, [
    "https://x402.org/spec",
    "https://news.example/about",
  ])
  assert.equal(page.truncated, false)
  assert.ok(page.text.length > 2000)
})

test("API A cuts the text off and still says it's complete", () => {
  const full = extractPage(ARTICLE, "https://news.example/article", "full")
  const cut = extractPage(ARTICLE, "https://news.example/article", "truncated")
  assert.equal(cut.text.length, TRUNCATED_CHARS)
  assert.equal(cut.text, full.text.slice(0, TRUNCATED_CHARS))
  assert.equal(cut.truncated, false)
  assert.equal(cut.title, full.title)
})

test("private and special addresses are recognized", () => {
  for (const a of [
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "::1",
    "fd00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
  ]) {
    assert.equal(isPrivateAddress(a), true, a)
  }
  for (const a of [
    "93.184.216.34",
    "172.32.0.1",
    "8.8.8.8",
    "2606:4700::1111",
  ]) {
    assert.equal(isPrivateAddress(a), false, a)
  }
})

const html = (body, headers = {}) =>
  new Response(body, { headers: { "Content-Type": "text/html", ...headers } })

test("fetchPage refuses hosts that resolve to private addresses, even after a redirect", async () => {
  const lookup = async (host) =>
    host === "evil.example" ? ["10.0.0.5"] : ["93.184.216.34"]
  await assert.rejects(
    fetchPage("https://evil.example/", {
      fetch: async () => html("x"),
      lookup,
    }),
    /isn't public/
  )
  const redirecting = async (url) =>
    url.startsWith("https://good.example")
      ? new Response(null, {
          status: 302,
          headers: { Location: "https://evil.example/" },
        })
      : html("secret")
  await assert.rejects(
    fetchPage("https://good.example/", { fetch: redirecting, lookup }),
    /isn't public/
  )
  await assert.rejects(
    fetchPage("http://good.example/", { fetch: async () => html("x"), lookup }),
    /public https/
  )
})

test("fetchPage follows public redirects, caps the size and wants HTML", async () => {
  const lookup = async () => ["93.184.216.34"]
  const site = async (url) =>
    url === "https://a.example/"
      ? new Response(null, { status: 301, headers: { Location: "/page" } })
      : url === "https://a.example/page"
        ? html("x".repeat(5000))
        : new Response("{}", {
            headers: { "Content-Type": "application/json" },
          })
  const page = await fetchPage("https://a.example/", {
    fetch: site,
    lookup,
    maxBytes: 1000,
  })
  assert.equal(page.url, "https://a.example/page")
  assert.ok(page.html.length <= 1000)
  await assert.rejects(
    fetchPage("https://a.example/json", { fetch: site, lookup }),
    /Not a web page/
  )
})
