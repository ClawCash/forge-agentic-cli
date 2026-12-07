import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import { test } from "node:test"
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  encodePaymentSignatureHeader,
} from "@x402/core/http"
import { createApp } from "../server/src/index.ts"
import { BASE, USDC_BASE } from "../server/src/v1/chains.ts"
import { daimoClient, daimoPayment, daimoSignatureValid, x402Checkout } from "../server/src/v1/seeding-pay.ts"
import { memoryApiReviewStore } from "../server/src/v1/store.ts"

// Paying a seeding run with x402 (agents) and with a Daimo checkout (people).

const PAY_TO = "0x5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed"
const AGENT_WALLET = "0xa9e0000000000000000000000000000000000001"
const WEBHOOK_SECRET = "whsec_test"
const json = (body, token, method = "POST") => ({
  method,
  headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
  body: JSON.stringify(body),
})
const auth = (token) => ({ headers: { Authorization: `Bearer ${token}` } })

// A facilitator that accepts any payment for Base and settles it.
function fakeFacilitator() {
  const settled = []
  return {
    settled,
    async getSupported() {
      return { kinds: [{ x402Version: 2, scheme: "exact", network: BASE }], extensions: [], signers: {} }
    },
    async verify(payload) {
      return { isValid: payload.payload.ok !== false, invalidReason: "bad_signature", payer: AGENT_WALLET }
    },
    async settle(payload, requirements) {
      const transaction = `0x${(settled.length + 1).toString(16).padStart(64, "a")}`
      settled.push({ payload, requirements, transaction })
      return { success: true, transaction, network: BASE, payer: AGENT_WALLET }
    },
  }
}

// Daimo's API, held in memory: sessions we create, and their later state.
function fakeDaimo() {
  const sessions = new Map()
  const fetcher = async (url, init = {}) => {
    const path = new URL(url).pathname
    if (init.method === "POST" && path === "/v1/sessions") {
      const body = JSON.parse(init.body)
      const session = {
        sessionId: `ses_${sessions.size + 1}xxxxxxxx`,
        clientSecret: "cs_secret",
        status: "requires_payment_method",
        metadata: body.metadata,
        destination: { ...body.destination },
      }
      sessions.set(session.sessionId, session)
      return Response.json({ session })
    }
    const id = decodeURIComponent(path.split("/").at(-1))
    return sessions.has(id) ? Response.json({ session: sessions.get(id) }) : new Response("{}", { status: 404 })
  }
  return { sessions, client: daimoClient({ apiKey: "dk_test", fetch: fetcher }) }
}

function setup() {
  const store = memoryApiReviewStore()
  const inbox = []
  const mails = []
  const txt = new Map()
  const facilitator = fakeFacilitator()
  const daimo = fakeDaimo()
  const app = createApp(null, {
    v1: {
      store,
      baseUrl: "https://reviews.test",
      secret: "test-secret-test-secret-test-secret-00",
      readTerms: async (url) =>
        url === "https://api.example.com/cheap"
          ? { live: true, status: 402, protocols: ["x402"], accepts: [{ network: BASE, asset: USDC_BASE, payTo: "0x1", amount: "10000" }] }
          : { live: true, status: 200, protocols: [], accepts: [] },
      findPayments: async () => [],
      seeding: { payTo: PAY_TO, runFeeUsd: 1 },
      seedingX402: x402Checkout(facilitator),
      daimo: daimo.client,
      daimoWebhookSecret: WEBHOOK_SECRET,
      sendCode: async (email, code) => inbox.push({ email, code }),
      sendEmail: async (to, subject, text) => mails.push({ to, subject, text }),
      resolveTxt: async (name) => {
        if (!txt.has(name)) throw new Error("ENOTFOUND")
        return [[txt.get(name)]]
      },
      fetch: async () => new Response("missing", { status: 404 }),
    },
  })
  return { app, store, inbox, mails, txt, facilitator, daimo }
}

async function verifiedMerchant(ctx, email = "owner@example.com") {
  await ctx.app.request("/v1/merchant/start", json({ email }))
  const { code } = ctx.inbox.at(-1)
  const { token } = await (await ctx.app.request("/v1/merchant/verify", json({ email, code }))).json()
  const claim = await (await ctx.app.request("/v1/merchant/claims", json({ domain: "api.example.com" }, token))).json()
  ctx.txt.set(claim.verification.dns.name, claim.verification.dns.value)
  await ctx.app.request("/v1/merchant/claims/api.example.com/check", json({}, token))
  return token
}

async function request(ctx, token) {
  const res = await ctx.app.request(
    "/v1/merchant/claims/api.example.com/seeding",
    json({ endpoints: ["https://api.example.com/cheap"] }, token)
  )
  assert.equal(res.status, 201)
  return res.json()
}

test("an agent pays a seeding run with x402, and the run is queued", async () => {
  const ctx = setup()
  const token = await verifiedMerchant(ctx)
  const quote = await request(ctx, token)
  assert.equal(quote.price_usd, 1.03)
  assert.equal(quote.payment.x402_url, `https://reviews.test/v1/merchant/seeding/${quote.id}/x402`)
  assert.match(quote.payment.how, /x402_url/)

  const url = `/v1/merchant/seeding/${quote.id}/x402`
  const first = await ctx.app.request(url)
  assert.equal(first.status, 402)
  const required = decodePaymentRequiredHeader(first.headers.get("payment-required"))
  const [accept] = required.accepts
  assert.equal(accept.network, BASE)
  assert.equal(accept.payTo, PAY_TO)
  assert.equal(accept.amount, "1030000")
  assert.equal(accept.asset.toLowerCase(), USDC_BASE.toLowerCase())

  // A payment that doesn't verify is turned away, and nothing settles.
  const bad = await ctx.app.request(url, {
    headers: { "PAYMENT-SIGNATURE": encodePaymentSignatureHeader({ x402Version: 2, accepted: accept, payload: { ok: false } }) },
  })
  assert.equal(bad.status, 402)
  assert.equal(ctx.facilitator.settled.length, 0)

  const paid = await ctx.app.request(url, {
    method: "POST",
    headers: { "PAYMENT-SIGNATURE": encodePaymentSignatureHeader({ x402Version: 2, accepted: accept, payload: { ok: true } }) },
  })
  assert.equal(paid.status, 200)
  const body = await paid.json()
  assert.equal(body.paid, true)
  assert.equal(body.request.status, "queued")
  assert.equal(decodePaymentResponseHeader(paid.headers.get("payment-response")).success, true)
  const stored = await ctx.store.seedingRequest(quote.id)
  assert.equal(stored.payerWallet, AGENT_WALLET)
  assert.equal(stored.paymentReference, `${BASE}:${ctx.facilitator.settled[0].transaction}`)
  assert.match(ctx.mails.at(-1).subject, /in the queue/)

  // Paying again is a no-op: nothing more settles.
  const again = await ctx.app.request(url)
  assert.equal(again.status, 200)
  assert.equal((await again.json()).paid, true)
  assert.equal(ctx.facilitator.settled.length, 1)
  assert.equal((await ctx.app.request("/v1/merchant/seeding/sr_nope/x402")).status, 404)
})

test("a connected agent's provider key can ask for seeding, and nothing else in the merchant API", async () => {
  const ctx = setup()
  const token = await verifiedMerchant(ctx)
  const { key } = await (await ctx.app.request("/v1/merchant/keys", json({}, token))).json()
  assert.match(key, /^mpk_/)
  const res = await ctx.app.request(
    "/v1/merchant/claims/api.example.com/seeding",
    json({ endpoints: ["https://api.example.com/cheap"] }, key)
  )
  assert.equal(res.status, 201)
  assert.match((await res.json()).payment.x402_url, /\/x402$/)
  assert.equal((await ctx.app.request("/v1/merchant/me", auth(key))).status, 401)
  assert.equal((await ctx.app.request("/v1/merchant/keys", json({}, key))).status, 401)
  const status = await (await ctx.app.request("/v1/provider/seeding", auth(key))).json()
  assert.match(status.requests[0].payment.x402_url, /^https:\/\/reviews\.test\/v1\/merchant\/seeding\//)
})

test("a person pays through Daimo; only that request's finished checkout queues the run", async () => {
  const ctx = setup()
  const token = await verifiedMerchant(ctx)
  const quote = await request(ctx, token)
  assert.equal(quote.payment.daimo, true)
  const base = `/v1/merchant/claims/api.example.com/seeding/${quote.id}`
  const started = await (await ctx.app.request(`${base}/daimo`, json({}, token))).json()
  assert.ok(started.session_id && started.client_secret)
  const session = ctx.daimo.sessions.get(started.session_id)
  assert.equal(session.destination.address, PAY_TO)
  assert.equal(session.destination.amountUnits, "1.03")
  assert.equal(session.metadata.seedingRequestId, quote.id)

  const check = () => ctx.app.request(`${base}/daimo/check`, json({ session_id: started.session_id }, token))
  assert.equal((await check()).status, 402)

  // Delivered, but short of the price.
  Object.assign(session, { status: "succeeded" })
  session.destination.delivery = { txHash: `0x${"d".repeat(64)}`, receivedUnits: "1.00" }
  assert.match((await (await check()).json()).error, /less than the price/)

  session.destination.delivery.receivedUnits = "1.03"
  const paid = await check()
  assert.equal(paid.status, 200)
  assert.equal((await paid.json()).status, "queued")
  assert.equal((await ctx.store.seedingRequest(quote.id)).paymentReference, `${BASE}:0x${"d".repeat(64)}`)
})

test("a checkout for another request, or to another address, pays nothing", () => {
  const request = { id: "sr_1", payTo: PAY_TO, priceUsd: 1.03 }
  const good = {
    sessionId: "ses_1",
    status: "succeeded",
    metadata: { seedingRequestId: "sr_1" },
    destination: { type: "evm", chainId: 8453, address: PAY_TO, tokenAddress: USDC_BASE, delivery: { txHash: "0xabc", receivedUnits: "1.03" } },
  }
  assert.equal(daimoPayment(good, request).transaction, "0xabc")
  assert.ok("problem" in daimoPayment({ ...good, metadata: { seedingRequestId: "sr_2" } }, request))
  assert.ok("problem" in daimoPayment({ ...good, destination: { ...good.destination, address: "0x1" } }, request))
  assert.ok("problem" in daimoPayment({ ...good, destination: { ...good.destination, chainId: 1 } }, request))
})

test("Daimo's webhook queues a paid run, and refuses an unsigned one", async () => {
  const ctx = setup()
  const token = await verifiedMerchant(ctx)
  const quote = await request(ctx, token)
  const base = `/v1/merchant/claims/api.example.com/seeding/${quote.id}`
  const { session_id } = await (await ctx.app.request(`${base}/daimo`, json({}, token))).json()
  Object.assign(ctx.daimo.sessions.get(session_id), { status: "succeeded" })
  ctx.daimo.sessions.get(session_id).destination.delivery = { txHash: `0x${"e".repeat(64)}`, receivedUnits: "1.03" }

  // The body claims nothing we trust: the session is read back from Daimo.
  const raw = JSON.stringify({ id: "evt_1", type: "session.succeeded", data: { session: { sessionId: session_id, metadata: { seedingRequestId: quote.id } } } })
  const t = Math.floor(Date.now() / 1000)
  const sig = createHmac("sha256", WEBHOOK_SECRET).update(`${t}.${raw}`).digest("hex")
  const unsigned = await ctx.app.request("/v1/merchant/daimo/webhook", { method: "POST", body: raw })
  assert.equal(unsigned.status, 401)
  assert.equal((await ctx.store.seedingRequest(quote.id)).status, "awaiting_payment")
  const signed = await ctx.app.request("/v1/merchant/daimo/webhook", {
    method: "POST",
    headers: { "Daimo-Signature": `t=${t},v1=${sig}` },
    body: raw,
  })
  assert.equal(signed.status, 200)
  assert.equal((await ctx.store.seedingRequest(quote.id)).status, "queued")
  assert.equal(daimoSignatureValid(`t=${t - 3600},v1=${sig}`, raw, WEBHOOK_SECRET), false)
})

test("a run's report names its agent and what each endpoint's review found", async () => {
  const { seedingView, SEEDING_HARNESS, SEEDING_MODEL } = await import("../server/src/v1/seeding.ts")
  const url = "https://skycast.example/weather"
  const run = {
    id: "sr_r", domain: "skycast.example", email: "p@example.com", endpoints: [{ url, priceUsd: 0.001 }],
    notes: null, status: "done", priceUsd: 0.51, payTo: PAY_TO, paidAt: new Date(), paymentTransaction: "0xabc",
    startedAt: new Date("2026-12-07T07:51:10Z"), finishedAt: new Date("2026-12-07T07:52:00Z"),
    createdAt: new Date(), updatedAt: new Date(),
  }
  const review = {
    id: "rev_1", task: "weather", result: "full", listing: "accurate", satisfaction: "satisfied", problems: [],
    promised: "Current weather", delivered: "Tokyo, 11.8 C", note: "held text", noteStatus: "held",
    priceUsd: 0.001, latencyMs: 1361, outputStatus: 200, outputType: "application/json", outputBytes: 209,
    advertisedFields: ["temp", "wind", "uv"], outputShape: { fields: ["temp", "wind"] }, createdAt: new Date(),
  }
  const view = seedingView(
    run,
    [{ id: "x", requestId: "sr_r", url, outcome: "reviewed", reviewId: "rev_1", detail: null }],
    {},
    new Map([["rev_1", review]])
  )
  assert.deepEqual(view.agent, { harness: SEEDING_HARNESS, model: SEEDING_MODEL })
  assert.equal(view.results[0].review.delivered, "Tokyo, 11.8 C")
  assert.deepEqual(view.results[0].review.fields_missing, ["uv"])
  assert.equal(view.results[0].review.note, null)
  // An unpaid quote hasn't been run by anything yet.
  assert.equal(seedingView({ ...run, status: "awaiting_payment" }).agent, null)
})
