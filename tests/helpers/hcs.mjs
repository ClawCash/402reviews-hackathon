// An in-memory HCS: a publisher that appends to topics, and a mirror node
// that serves them in the mirror node's REST format (base64, paginated).
// `lagMs` hides new messages for a while, like the real mirror node.
export function memoryHcs({
  pageSize = 2,
  start = 1731000000,
  lagMs = 0,
} = {}) {
  const topics = new Map()
  let clock = start
  const append = (topicId, message, payer = "0.0.1000") => {
    const list = topics.get(topicId) ?? []
    topics.set(topicId, list)
    const sequence = list.length + 1
    clock += 1
    list.push({
      sequence_number: sequence,
      consensus_timestamp: `${clock}.000000001`,
      payer_account_id: payer,
      message: Buffer.from(
        typeof message === "string" ? message : JSON.stringify(message)
      ).toString("base64"),
      chunk_info: null,
      visibleAt: Date.now() + lagMs,
    })
    return sequence
  }
  const publisher = {
    network: "testnet",
    submitted: [],
    async submit(topicId, message) {
      const sequence = append(topicId, message)
      publisher.submitted.push({ topicId, message, sequence })
      return { topicId, sequence, transactionId: `0.0.1000@${clock}.000000000` }
    },
  }
  const mirror = {
    mirrorNode: "https://mirror.test",
    fetch: async (url) => {
      const u = new URL(url)
      const match = /^\/api\/v1\/topics\/([\d.]+)\/messages$/.exec(u.pathname)
      if (!match) return new Response("{}", { status: 404 })
      const all = (topics.get(match[1]) ?? [])
        .filter((m) => m.visibleAt <= Date.now())
        .map(({ visibleAt, ...m }) => m)
      const gt = /^gt:(\d+)$/.exec(u.searchParams.get("sequencenumber") ?? "")
      const after = gt ? Number(gt[1]) : 0
      const page = all
        .filter((m) => m.sequence_number > after)
        .slice(0, pageSize)
      const last = page.at(-1)
      const next =
        last && all.some((m) => m.sequence_number > last.sequence_number)
          ? `/api/v1/topics/${match[1]}/messages?order=asc&limit=${pageSize}&sequencenumber=gt:${last.sequence_number}`
          : null
      return new Response(JSON.stringify({ messages: page, links: { next } }), {
        headers: { "Content-Type": "application/json" },
      })
    },
  }
  return { publisher, mirror, append, topics, clock: () => clock }
}
