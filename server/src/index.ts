import { pathToFileURL } from "node:url"
import { randomBytes } from "node:crypto"
import { serve } from "@hono/node-server"
import type { FacilitatorClient } from "@x402/core/server"
import { Hono } from "hono"
import { createPublicClient, http } from "viem"
import { z } from "zod"
import { HEDERA_TESTNET } from "../../shared/src/networks.ts"
import { approvalRoutes } from "./approvals.ts"
import { loadConfig, publicBaseUrl, type ServerConfig } from "./config.ts"
import { memoryStore, postgresStore } from "./db/store.ts"
import { forwarder } from "./forward.ts"
import {
  hashKey,
  resendMailer,
  resendNotifier,
  resendSender,
} from "./v1/accounts.ts"
import { chainFinder, chainRefunds } from "./v1/chains.ts"
import { parseAdminEmails } from "./v1/admin.ts"
import { mcpRoutes } from "./v1/mcp.ts"
import { DEFAULT_APP_URL, oauthRoutes } from "./v1/oauth.ts"
import { providerMcpRoutes } from "./v1/provider.ts"
import { type V1Deps, v1Routes } from "./v1/routes.ts"
import { memoryApiReviewStore, postgresApiReviewStore } from "./v1/store.ts"
import { healthChecker, listingFinder } from "./v1/health.ts"
import { profileReader } from "./v1/profiles.ts"
import { advertisedReader, termsReader } from "./v1/terms.ts"
import { DEMO_APIS } from "./demo-apis.ts"
import {
  extractPage,
  fetchPage,
  PAGE_APIS,
  type PageFetchDeps,
  PageError,
} from "./pages.ts"
import { extractInvoice } from "./invoice.ts"
import { demoApiPaywall } from "./payments.ts"
import { privateKeyToAccount } from "viem/accounts"
import {
  memoryReceiptLog,
  type ReceiptLog,
  receipts,
} from "../../packages/receipts/src/seller.ts"
import {
  logoSvg,
  registrationFile,
  registrationPath,
  wellKnownRegistration,
} from "./registration.ts"
import { type ReviewDeps, reviewRoutes } from "./reviews.ts"
import {
  type ReceiptRoutesDeps,
  receiptRoutes,
  sellerKeyLookup,
} from "./receipts/routes.ts"
import { receiptReviewStore } from "./receipts/store.ts"
import { resolver as makeResolver } from "./resolver/resolver.ts"
import {
  hederaNetwork,
  mirrorNodeFor,
  operatorClient,
  sdkPublisher,
  topicsFromEnv,
} from "./hedera/hcs.ts"
import { type WorldSignIn, worldSignIn } from "./world.ts"

const InvoiceRequest = z.object({ text: z.string().min(1).max(20_000) })

// `config` is null when the Hedera demo isn't configured; the /v1 API needs
// none of it.
export function createApp(
  config: ServerConfig | null,
  deps: {
    facilitator?: FacilitatorClient
    reviews?: Omit<ReviewDeps, "baseUrl">
    world?: WorldSignIn | null
    approvalTtlMs?: number
    v1?: V1Deps
    receiptLog?: ReceiptLog
    receiptReviews?: ReceiptRoutesDeps
    pages?: PageFetchDeps
  } = {}
) {
  const app = new Hono()

  app.get("/health", (c) => c.json({ ok: true }))

  if (deps.v1) {
    app.route("/v1", v1Routes(deps.v1))
    // Apps sign providers in to the providers MCP through these.
    const store = deps.v1.store
    app.route(
      "/",
      oauthRoutes({
        store,
        apiBase: deps.v1.baseUrl,
        appBase: deps.v1.appUrl ?? DEFAULT_APP_URL,
      })
    )
    app.route(
      "/mcp/providers",
      providerMcpRoutes({
        call: (path, init) => app.request(path, init),
        apiBase: deps.v1.baseUrl,
        liveKey: async (key) => !!(await store.providerKey(hashKey(key))),
      })
    )
    app.route(
      "/mcp",
      mcpRoutes({
        baseUrl: deps.v1.baseUrl,
        call: (path, init) => app.request(path, init),
      })
    )
  }
  // Receipt-backed reviews, challenges and reveals (the hackathon build).
  if (deps.receiptReviews) {
    app.route("/receipts", receiptRoutes(deps.receiptReviews))
  }

  if (!config) return app

  app.get("/.well-known/agent-registration.json", (c) =>
    c.json(wellKnownRegistration(config))
  )

  // Receipts wrap the paywall: the key is announced in every 402, and each
  // settled call gets a signed receipt. The seller's log answers challenges.
  if (config.receiptKey) {
    const log = deps.receiptLog ?? memoryReceiptLog()
    const signer = receipts({
      key: privateKeyToAccount(config.receiptKey),
      onReceipt: log.add,
    })
    // Only on the paid routes: it reads the request body.
    for (const api of [...DEMO_APIS, ...PAGE_APIS]) app.use(api.path, signer)
    app.get("/receipts/issued/:tx", (c) => {
      const receipt = log.get(c.req.param("tx"))
      return receipt
        ? c.json(receipt)
        : c.json({ error: "No receipt issued for that payment" }, 404)
    })
  }

  // Unpaid requests to the demo APIs get a 402 with Hedera testnet USDC terms.
  app.use(demoApiPaywall(config, deps.facilitator))

  // The receipts demo's page extractors. Failures return 4xx/5xx, which the
  // paywall doesn't charge for.
  const PageRequest = z.object({ url: z.url({ protocol: /^https$/ }) })
  for (const api of PAGE_APIS) {
    app.post(api.path, async (c) => {
      const body = PageRequest.safeParse(await c.req.json().catch(() => null))
      if (!body.success) {
        return c.json({ error: 'Send JSON: {"url": "https://…"}' }, 400)
      }
      try {
        const page = await fetchPage(body.data.url, deps.pages ?? { fetch })
        return c.json(extractPage(page.html, page.url, api.mode))
      } catch (error) {
        const message =
          error instanceof PageError ? error.message : "Couldn't fetch the page"
        return c.json({ error: message }, 422)
      }
    })
  }

  for (const api of DEMO_APIS) {
    app.post(api.path, async (c) => {
      const body = InvoiceRequest.safeParse(
        await c.req.json().catch(() => null)
      )
      if (!body.success) {
        return c.json({ error: 'Send JSON: {"text": "<invoice text>"}' }, 400)
      }
      return c.json(extractInvoice(body.data.text, api.mode))
    })
    app.get(registrationPath(api), (c) => c.json(registrationFile(config, api)))
    app.get(`/${api.id}/logo.svg`, (c) =>
      c.body(logoSvg(api), 200, { "Content-Type": "image/svg+xml" })
    )
  }

  if (deps.reviews) {
    app.route(
      "/",
      approvalRoutes({
        store: deps.reviews.store,
        baseUrl: config.baseUrl,
        world: deps.world ?? null,
        ttlMs: deps.approvalTtlMs,
      })
    )
    app.route("/", reviewRoutes({ ...deps.reviews, baseUrl: config.baseUrl }))
  }

  return app
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? "").href

if (isMain && process.env.FORWARD_TO) {
  // Moving hosts: pass every request on to the new deployment, unchanged.
  serve({
    fetch: forwarder(process.env.FORWARD_TO),
    port: Number(process.env.PORT ?? 8787),
  })
  console.log(`forwarding every request to ${process.env.FORWARD_TO}`)
} else if (isMain) {
  const env = process.env
  const config =
    env.SERVICE_OWNER_HEDERA_ACCOUNT_ID || env.SERVICE_OWNER_PRIVATE_KEY
      ? await loadConfig()
      : null
  const port = Number(env.PORT ?? 8787)
  const store = env.DATABASE_URL
    ? await postgresStore(env.DATABASE_URL)
    : (console.warn("DATABASE_URL is not set; reviews are kept in memory"),
      memoryStore())
  const v1: V1Deps = {
    store: env.DATABASE_URL
      ? await postgresApiReviewStore(env.DATABASE_URL)
      : memoryApiReviewStore(),
    baseUrl: publicBaseUrl(env),
    appUrl: env.APP_URL,
    // Only signs short-lived challenges, so a restart costs at most a retry.
    secret: env.REVIEWS_SECRET ?? randomBytes(32).toString("base64"),
    baseRpcUrl: env.BASE_RPC_URL,
    findPayments: chainFinder(env),
    findRefund: chainRefunds(env),
    sendCode: resendSender(env),
    adminEmails: parseAdminEmails(env.ADMIN_EMAILS),
    notify: resendNotifier(env, parseAdminEmails(env.ADMIN_EMAILS)),
    sendEmail: resendMailer(env),
    google:
      env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
        ? {
            clientId: env.GOOGLE_CLIENT_ID,
            clientSecret: env.GOOGLE_CLIENT_SECRET,
          }
        : null,
    readTerms: termsReader(undefined, undefined, {
      listings: listingFinder(),
    }),
    readAdvertised: advertisedReader(),
    readProfile: profileReader(),
  }
  const hedera = createPublicClient({
    chain: HEDERA_TESTNET.evmChain,
    transport: http(process.env.HEDERA_RPC_URL ?? HEDERA_TESTNET.evmRpcUrl),
  })
  const world =
    process.env.WORLD_CLIENT_ID && process.env.WORLD_CLIENT_SECRET
      ? worldSignIn({
          issuer: process.env.WORLD_ISSUER ?? "https://auth.world.org",
          clientId: process.env.WORLD_CLIENT_ID,
          clientSecret: process.env.WORLD_CLIENT_SECRET,
          redirectUri: `${v1.baseUrl}/approvals/callback`,
        })
      : (console.warn("WORLD_CLIENT_ID is not set; human approvals are off"),
        null)
  // Receipt-backed reviews: HCS topics and the resolver, when configured.
  const receiptsMirror = { fetch, mirrorNode: mirrorNodeFor(env) }
  const operator = operatorClient(env)
  const topics = topicsFromEnv(env)
  const publisher = operator
    ? sdkPublisher(operator.client, operator.network)
    : null
  if (!publisher || !topics) {
    console.warn(
      "HEDERA_OPERATOR_* or RECEIPTS_TOPIC_ID/CHALLENGES_TOPIC_ID not set; receipt reviews stay off Hedera"
    )
  }
  const receiptStore = receiptReviewStore(env.RECEIPTS_STORE_FILE)
  const receiptResolver = topics
    ? makeResolver({
        store: receiptStore,
        topics,
        mirror: receiptsMirror,
        publisher,
        revealWindowMs: Number(env.REVEAL_WINDOW_SECONDS ?? 72 * 3600) * 1000,
        log: (line) => console.log(`[resolver] ${line}`),
      })
    : null
  receiptResolver?.start(Number(env.RESOLVER_POLL_MS ?? 5000))
  const app = createApp(config, {
    receiptReviews: {
      store: receiptStore,
      network: hederaNetwork(env),
      topics,
      publisher,
      resolver: receiptResolver,
      mirror: receiptsMirror,
      sellerKeyFor: sellerKeyLookup(fetch),
    },
    v1,
    world,
    reviews: {
      store,
      fetch,
      mirror: { fetch },
      registry: hedera,
      receipts: hedera,
      allowRepeatHumanReviews:
        process.env.ALLOW_REPEAT_HUMAN_REVIEWS === "true",
    },
  })
  healthChecker({
    store: v1.store,
    readTerms: termsReader(undefined, undefined, { specs: false }),
  }).start()
  serve({ fetch: app.fetch, port })
  console.log(`server listening on http://localhost:${port} (${v1.baseUrl})`)
}
