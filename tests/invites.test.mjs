import assert from "node:assert/strict"
import { test } from "node:test"
import { createApp } from "../server/src/index.ts"
import { BASE, USDC_BASE } from "../server/src/v1/chains.ts"
import { applySeeds, siteOf } from "../server/src/v1/credits.ts"
import { memoryApiReviewStore } from "../server/src/v1/store.ts"

// Invites and free endpoint seeds: a merchant invites another, and once the
// new merchant verifies an API of their own with a live paid endpoint, both
// get free endpoint seeds, which pay for whole endpoints in a seeding run.

const PAY_TO = "0x5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed"
const json = (body, token) => ({
  method: "POST",
  headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
  body: JSON.stringify(body ?? {}),
})
const auth = (token) => ({ headers: { Authorization: `Bearer ${token}` } })
// Atomic USDC per call for each path, on any domain that's live.
const PRICES = { "/search": "10000", "/scrape": "20000", "/enrich": "50000" }

// `specOn` says which hosts publish the openapi.json; all of them by default.
function setup({ welcomeSeeds = 0, specOn = () => true } = {}) {
  const store = memoryApiReviewStore()
  const inbox = []
  const mails = []
  const txt = new Map()
  // Domains whose endpoints answer with payment terms.
  const live = new Set()
  const app = createApp(null, {
    v1: {
      store,
      baseUrl: "https://reviews.test",
      secret: "test-secret-test-secret-test-secret-00",
      readTerms: async (url) => {
        const { hostname, pathname } = new URL(url)
        return live.has(hostname) && PRICES[pathname]
          ? { live: true, status: 402, protocols: ["x402"], accepts: [{ network: BASE, asset: USDC_BASE, payTo: "0x1", amount: PRICES[pathname] }] }
          : { live: true, status: 404, protocols: [], accepts: [] }
      },
      findPayments: async () => [],
      seeding: { payTo: PAY_TO, runFeeUsd: 0.5, welcomeSeeds },
      sendCode: async (email, code) => inbox.push({ email, code }),
      sendEmail: async (to, subject, text) => mails.push({ to, subject, text }),
      resolveTxt: async (name) => {
        if (!txt.has(name)) throw new Error("ENOTFOUND")
        return [[txt.get(name)]]
      },
      // Every API publishes the same three paid paths, unpriced, so their
      // price is read from the endpoint itself.
      fetch: async (url) =>
        String(url).endsWith("/openapi.json") && specOn(new URL(String(url)).hostname)
          ? Response.json({ openapi: "3.1.0", paths: Object.fromEntries(Object.keys(PRICES).map((path) => [path, { post: { "x-payment-info": { protocols: [{ x402: {} }] } } }])) })
          : new Response("missing", { status: 404 }),
      assertPublic: async () => {},
    },
  })
  return { app, store, inbox, mails, txt, live }
}

async function signIn(ctx, email) {
  await ctx.app.request("/v1/merchant/start", json({ email }))
  const { code } = ctx.inbox.findLast((row) => row.email === email)
  const res = await ctx.app.request("/v1/merchant/verify", json({ email, code }))
  return (await res.json()).token
}

async function verify(ctx, token, domain) {
  const claim = await (await ctx.app.request("/v1/merchant/claims", json({ domain }, token))).json()
  ctx.txt.set(claim.verification.dns.name, claim.verification.dns.value)
  const res = await ctx.app.request(`/v1/merchant/claims/${domain}/check`, json({}, token))
  assert.equal((await res.json()).status, "verified")
}

const me = async (ctx, token) => (await ctx.app.request("/v1/merchant/me", auth(token))).json()
const accept = (ctx, token, code) => ctx.app.request("/v1/merchant/invite/accept", json({ code }, token))

async function inviter(ctx) {
  ctx.live.add("api.alpha.com")
  const token = await signIn(ctx, "a@alpha.com")
  await verify(ctx, token, "api.alpha.com")
  return { token, code: (await me(ctx, token)).invite.code }
}

test("an invited merchant who verifies an API of their own earns both sides free endpoint seeds", async () => {
  const ctx = setup()
  const a = await inviter(ctx)
  assert.match(a.code, /^[A-HJ-NP-Z2-9]{8}$/)
  assert.equal((await me(ctx, a.token)).free_seeds, 0)

  const b = await signIn(ctx, "b@beta.dev")
  assert.equal((await accept(ctx, b, a.code.toLowerCase())).status, 201)
  assert.deepEqual((await me(ctx, b)).invited, { status: "pending" })
  assert.deepEqual((await me(ctx, a.token)).invite.invites.map((row) => row.status), ["pending"])

  ctx.live.add("api.beta.dev")
  await verify(ctx, b, "api.beta.dev")
  assert.equal((await me(ctx, b)).free_seeds, 5)
  const inviterView = await me(ctx, a.token)
  assert.equal(inviterView.free_seeds, 5)
  // The inviter sees the site that earned it, never the invitee's email.
  assert.deepEqual(
    inviterView.invite.invites.map(({ status, domain }) => ({ status, domain })),
    [{ status: "rewarded", domain: "beta.dev" }]
  )
  assert.doesNotMatch(JSON.stringify(inviterView.invite), /b@beta\.dev/)
  assert.ok(ctx.mails.some((mail) => mail.to === "a@alpha.com" && /5 free endpoint seeds/.test(mail.subject)))
})

test("invites can't be farmed: own links, existing merchants, the inviter's own site, and dead APIs earn nothing", async () => {
  const ctx = setup()
  const a = await inviter(ctx)
  assert.equal((await accept(ctx, a.token, a.code)).status, 400)
  assert.equal((await accept(ctx, a.token, "ZZZZZZZZ")).status, 404)

  // Someone who already added an API can't take an invite.
  ctx.live.add("api.gamma.io")
  const old = await signIn(ctx, "c@gamma.io")
  await verify(ctx, old, "api.gamma.io")
  assert.equal((await accept(ctx, old, a.code)).status, 409)

  // The inviter's own site, under another email, earns nothing.
  const twin = await signIn(ctx, "twin@alpha.com")
  assert.equal((await accept(ctx, twin, a.code)).status, 201)
  ctx.live.add("docs.alpha.com")
  await verify(ctx, twin, "docs.alpha.com")
  assert.equal((await me(ctx, twin)).free_seeds, 0)
  assert.equal((await me(ctx, a.token)).free_seeds, 0)

  // A domain with no live paid endpoint earns nothing until it has one.
  const d = await signIn(ctx, "d@delta.ai")
  await accept(ctx, d, a.code)
  await verify(ctx, d, "api.delta.ai")
  assert.equal((await me(ctx, d)).free_seeds, 0)
  ctx.live.add("api.delta.ai")
  const scan = await (await ctx.app.request("/v1/merchant/claims/api.delta.ai/endpoints", auth(d))).json()
  assert.equal(scan.free_seeds, 5)
  assert.equal((await me(ctx, a.token)).free_seeds, 5)

  // One invite per merchant, and each site earns once.
  const other = await inviter(setup())
  assert.equal((await accept(ctx, d, other.code)).status, 404)
  const e = await signIn(ctx, "e@delta.ai")
  await accept(ctx, e, a.code)
  ctx.live.add("v2.delta.ai")
  await verify(ctx, e, "v2.delta.ai")
  assert.equal((await me(ctx, e)).free_seeds, 0)
  assert.equal((await me(ctx, a.token)).free_seeds, 5)
})

test("free endpoint seeds pay for a whole run, which starts at once", async () => {
  const ctx = setup({ welcomeSeeds: 2 })
  ctx.live.add("api.alpha.com")
  const token = await signIn(ctx, "a@alpha.com")
  await verify(ctx, token, "api.alpha.com")
  assert.equal((await me(ctx, token)).free_seeds, 2)

  const res = await ctx.app.request(
    "/v1/merchant/claims/api.alpha.com/seeding",
    json({ endpoints: ["https://api.alpha.com/search"] }, token)
  )
  assert.equal(res.status, 201)
  const run = await res.json()
  assert.equal(run.status, "queued")
  assert.equal(run.price_usd, 0)
  assert.equal(run.free_endpoints, 1)
  assert.equal(run.endpoints[0].free, true)
  assert.equal(run.payment, undefined)
  assert.ok(run.paid_at)
  assert.equal((await me(ctx, token)).free_seeds, 1)
  assert.ok(ctx.mails.some((mail) => /free seeding run/.test(mail.subject)))

  // The worker picks it up like any paid run.
  const next = await ctx.store.claimNextSeeding(new Date())
  assert.equal(next.id, run.id)
})

test("seeds cover the priciest endpoints first, the rest is quoted, and changing the quote reprices it", async () => {
  const ctx = setup({ welcomeSeeds: 1 })
  ctx.live.add("api.alpha.com")
  const token = await signIn(ctx, "a@alpha.com")
  await verify(ctx, token, "api.alpha.com")

  const quote = await (
    await ctx.app.request(
      "/v1/merchant/claims/api.alpha.com/seeding",
      json({ endpoints: ["https://api.alpha.com/search", "https://api.alpha.com/enrich"] }, token)
    )
  ).json()
  assert.equal(quote.status, "awaiting_payment")
  // /enrich ($0.05) is free; /search pays the run fee and 3 calls.
  assert.deepEqual(quote.endpoints.map((e) => [new URL(e.url).pathname, e.free]), [["/search", false], ["/enrich", true]])
  assert.equal(quote.price_usd, 0.53)
  assert.equal(quote.payment.amount_usd, 0.53)
  assert.equal((await me(ctx, token)).free_seeds, 0)
  // The scan counts the seed the quote holds as free again.
  const scan = await (await ctx.app.request("/v1/merchant/claims/api.alpha.com/endpoints", auth(token))).json()
  assert.equal(scan.free_seeds, 1)

  // Down to one endpoint, the seed covers it all, and the run starts.
  const changed = await (
    await ctx.app.request("/v1/merchant/claims/api.alpha.com/seeding", json({ endpoints: ["https://api.alpha.com/search"] }, token))
  ).json()
  assert.equal(changed.id, quote.id)
  assert.equal(changed.status, "queued")
  assert.equal(changed.price_usd, 0)
  assert.equal((await me(ctx, token)).free_seeds, 0)
})

test("a new merchant's welcome seeds come once per email and once per site", async () => {
  const ctx = setup({ welcomeSeeds: 3 })
  ctx.live.add("api.alpha.com")
  ctx.live.add("docs.alpha.com")
  const a = await signIn(ctx, "a@alpha.com")
  await verify(ctx, a, "api.alpha.com")
  assert.equal((await me(ctx, a)).free_seeds, 3)
  const twin = await signIn(ctx, "twin@alpha.com")
  await verify(ctx, twin, "docs.alpha.com")
  assert.equal((await me(ctx, twin)).free_seeds, 0)
})

test("the dashboard tour shows until it's finished or skipped", async () => {
  const ctx = setup()
  const token = await signIn(ctx, "a@alpha.com")
  assert.equal((await me(ctx, token)).tour_done, false)
  assert.equal((await ctx.app.request("/v1/merchant/tour", json({}, token))).status, 200)
  assert.equal((await me(ctx, token)).tour_done, true)
})

test("free seeds go to whole endpoints, the priciest first, and a site is its registrable domain", () => {
  const marked = applySeeds(
    [
      { url: "a", priceUsd: 0.01 },
      { url: "b", priceUsd: 0.5 },
      { url: "c", priceUsd: 0.05, free: true },
    ],
    2
  )
  assert.deepEqual(marked.map((e) => [e.url, Boolean(e.free)]), [["a", false], ["b", true], ["c", true]])
  assert.equal(siteOf("api.example.co.uk"), "example.co.uk")
  assert.equal(siteOf("one.onrender.com"), "one.onrender.com")
})

test("an API claimed as a bare domain but served from www. is still found and earns its welcome seed", async () => {
  const ctx = setup({ welcomeSeeds: 1, specOn: (host) => host === "www.beta.com" })
  ctx.live.add("www.beta.com")
  const token = await signIn(ctx, "b@beta.com")
  await verify(ctx, token, "beta.com")
  assert.equal((await me(ctx, token)).free_seeds, 1)
  const scan = await (await ctx.app.request("/v1/merchant/claims/beta.com/endpoints", auth(token))).json()
  assert.ok(scan.endpoints.some((endpoint) => endpoint.url === "https://www.beta.com/search"))
})

test("endpoints that answer with live prices earn the welcome seed even when no scan finds them", async () => {
  const ctx = setup({ welcomeSeeds: 1, specOn: () => false })
  ctx.live.add("api.gamma.com")
  const token = await signIn(ctx, "g@gamma.com")
  await verify(ctx, token, "api.gamma.com")
  // Nothing published to scan, so nothing earned yet.
  assert.equal((await me(ctx, token)).free_seeds, 0)
  // Asking for a run, say from a coding agent with the URLs, proves it live.
  const run = await (
    await ctx.app.request("/v1/merchant/claims/api.gamma.com/seeding", json({ endpoints: ["https://api.gamma.com/search"] }, token))
  ).json()
  assert.equal(run.status, "queued")
  assert.equal(run.price_usd, 0)
  assert.equal(run.free_endpoints, 1)
})

test("a dead endpoint can't be quoted, so it earns nothing", async () => {
  const ctx = setup({ welcomeSeeds: 1, specOn: () => false })
  const token = await signIn(ctx, "d@delta.com")
  await verify(ctx, token, "api.delta.com")
  const res = await ctx.app.request("/v1/merchant/claims/api.delta.com/seeding", json({ endpoints: ["https://api.delta.com/search"] }, token))
  assert.equal(res.status, 400)
  assert.equal((await me(ctx, token)).free_seeds, 0)
})
