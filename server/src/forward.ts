// While the API moves to a new host, the old deployment runs with
// FORWARD_TO=https://<new host> and passes every request on unchanged, so
// agents keep working while domains and DNS move over, and every write lands
// in the new database.

// Headers that belong to one connection, or that fetch sets itself.
const HOP_BY_HOP = new Set([
  "host",
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
  "content-length",
  "accept-encoding",
])

export function forwarder(target: string, fetcher: typeof fetch = fetch) {
  const base = new URL(target)
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const headers = new Headers()
    request.headers.forEach((value, name) => {
      if (!HOP_BY_HOP.has(name)) headers.set(name, value)
    })
    headers.set("x-forwarded-host", url.host)
    const hasBody = request.method !== "GET" && request.method !== "HEAD"
    const response = await fetcher(new URL(url.pathname + url.search, base), {
      method: request.method,
      headers,
      body: hasBody ? await request.arrayBuffer() : undefined,
      redirect: "manual",
    })
    // fetch has already decoded the body, so its encoding and length no
    // longer apply.
    const out = new Headers(response.headers)
    for (const name of ["content-encoding", "content-length", "transfer-encoding", "connection"]) {
      out.delete(name)
    }
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: out,
    })
  }
}
