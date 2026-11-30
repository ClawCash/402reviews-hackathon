import assert from "node:assert/strict"
import { test } from "node:test"
import { forwarder } from "../server/src/forward.ts"

// While the API moves hosts, the old deployment passes every request on to the
// new one unchanged.

test("forwards method, path, query, headers and body, and passes the reply back", async () => {
  let seen
  const forward = forwarder("https://new.example", async (url, init) => {
    seen = { url: String(url), ...init, headers: Object.fromEntries(init.headers) }
    return new Response('{"ok":true}', {
      status: 201,
      headers: { "content-type": "application/json", "content-encoding": "gzip", "x-test": "1" },
    })
  })

  const res = await forward(
    new Request("https://api.402reviews.xyz/mcp?as_of=2026-11-27T12:50:00Z", {
      method: "POST",
      headers: { "content-type": "application/json", "x-reviews-key": "k", "accept-encoding": "gzip" },
      body: '{"jsonrpc":"2.0"}',
    })
  )

  assert.equal(seen.url, "https://new.example/mcp?as_of=2026-11-27T12:50:00Z")
  assert.equal(seen.method, "POST")
  assert.equal(new TextDecoder().decode(seen.body), '{"jsonrpc":"2.0"}')
  assert.equal(seen.headers["x-reviews-key"], "k")
  assert.equal(seen.headers["x-forwarded-host"], "api.402reviews.xyz")
  assert.equal(seen.headers["accept-encoding"], undefined)
  assert.equal(seen.redirect, "manual")

  assert.equal(res.status, 201)
  assert.equal(res.headers.get("x-test"), "1")
  // fetch already decoded the body, so the encoding header must not survive.
  assert.equal(res.headers.get("content-encoding"), null)
  assert.deepEqual(await res.json(), { ok: true })
})

test("GET requests carry no body, and redirects are passed back as they are", async () => {
  let seen
  const forward = forwarder("https://new.example", async (url, init) => {
    seen = init
    return new Response(null, { status: 302, headers: { location: "https://providers.402reviews.xyz/merchants" } })
  })
  const res = await forward(new Request("https://api.402reviews.xyz/oauth/authorize?client_id=x"))
  assert.equal(seen.body, undefined)
  assert.equal(res.status, 302)
  assert.equal(res.headers.get("location"), "https://providers.402reviews.xyz/merchants")
})
