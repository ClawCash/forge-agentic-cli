import assert from "node:assert/strict"
import { test } from "node:test"
import { createApp } from "../server/src/index.ts"
import { buildAdminStats, buildMerchantStats, buildRevenue, parseAdminEmails } from "../server/src/v1/admin.ts"
import { memoryApiReviewStore } from "../server/src/v1/store.ts"

const ADMIN = "boss@example.com"

const json = (body, headers = {}) => ({
  method: "POST",
  headers: { "Content-Type": "application/json", ...headers },
  body: JSON.stringify(body),
})

function setup({ store = memoryApiReviewStore(), adminEmails = [ADMIN], teamEmails } = {}) {
  const inbox = []
  const app = createApp(null, {
    v1: {
      store,
      baseUrl: "https://reviews.test",
      secret: "test-secret-test-secret-test-secret-00",
      readTerms: async () => ({ live: false, status: 404, accepts: [] }),
      findPayments: async () => [],
      sendCode: async (email, code, purpose = "signup") =>
        inbox.push({ email, code, purpose }),
      adminEmails,
      teamEmails,
    },
  })
  return { app, store, inbox }
}

async function signIn(app, inbox, email = ADMIN) {
  await app.request("/v1/admin/start", json({ email }))
  const { code } = inbox.at(-1)
  return (await app.request("/v1/admin/verify", json({ email, code }))).json()
}

const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } })

test("admin emails are read from a comma-separated list", () => {
  assert.deepEqual(parseAdminEmails(" Boss@Example.com, ,b@x.io "), [
    "boss@example.com",
    "b@x.io",
  ])
  assert.deepEqual(parseAdminEmails(undefined), [])
})

test("only allowlisted emails get an admin code, and the answer doesn't say who is one", async () => {
  const { app, inbox } = setup()
  const other = await app.request(
    "/v1/admin/start",
    json({ email: "someone@example.org" })
  )
  const admin = await app.request("/v1/admin/start", json({ email: ADMIN }))
  assert.deepEqual(await other.json(), await admin.json())
  assert.equal(inbox.length, 1)
  assert.deepEqual(
    { email: inbox[0].email, purpose: inbox[0].purpose },
    { email: ADMIN, purpose: "admin" }
  )
  const wrong = await app.request(
    "/v1/admin/verify",
    json({ email: "someone@example.org", code: inbox[0].code })
  )
  assert.equal(wrong.status, 401)
})

test("admin sign-in is off until ADMIN_EMAILS is set", async () => {
  const { app } = setup({ adminEmails: [] })
  const res = await app.request("/v1/admin/start", json({ email: ADMIN }))
  assert.equal(res.status, 503)
})

test("a wrong code fails, the right one opens the stats, and sign-out closes them", async () => {
  const { app, inbox } = setup()
  await app.request("/v1/admin/start", json({ email: ADMIN }))
  const bad = await app.request(
    "/v1/admin/verify",
    json({
      email: ADMIN,
      code: inbox[0].code === "000000" ? "111111" : "000000",
    })
  )
  assert.equal(bad.status, 401)
  const good = await app.request(
    "/v1/admin/verify",
    json({ email: ADMIN, code: inbox[0].code })
  )
  const { token } = await good.json()
  assert.match(token, /^ads_/)

  assert.equal((await app.request("/v1/admin/stats")).status, 401)
  const stats = await app.request("/v1/admin/stats", bearer(token))
  assert.equal(stats.status, 200)
  assert.equal(stats.headers.get("cache-control"), "no-store")

  await app.request("/v1/admin/logout", { method: "POST", ...bearer(token) })
  assert.equal(
    (await app.request("/v1/admin/stats", bearer(token))).status,
    401
  )
})

test("removing an email from ADMIN_EMAILS ends its sessions", async () => {
  const store = memoryApiReviewStore()
  const first = setup({ store })
  const { token } = await signIn(first.app, first.inbox)
  const later = setup({ store, adminEmails: ["someone@else.com"] })
  assert.equal(
    (await later.app.request("/v1/admin/stats", bearer(token))).status,
    401
  )
})

test("stats show sign-ups, their requests and active users, and admin use isn't counted", async () => {
  const { app, inbox } = setup()
  await app.request("/v1/auth/start", json({ email: "agent@example.com" }))
  const signup = await app.request(
    "/v1/auth/verify",
    json({ email: "agent@example.com", code: inbox.at(-1).code })
  )
  const { api_key } = await signup.json()
  await app.request("/v1/ratings", {
    headers: { "X-Reviews-Key": api_key, "User-Agent": "test-agent" },
  })
  await app.request("/v1/ratings", { headers: { "User-Agent": "anon" } })

  const { token } = await signIn(app, inbox)
  const stats = await (
    await app.request("/v1/admin/stats", bearer(token))
  ).json()
  assert.deepEqual(stats.active, { dau: 1, wau: 1, mau: 1, tau: 1 })
  assert.equal(stats.totals.users, 1)
  assert.equal(stats.totals.requests_last_30_days, 2)
  assert.equal(stats.totals.anonymous_requests_last_30_days, 1)
  assert.equal(stats.people.length, 1)
  assert.equal(stats.people[0].email, "agent@example.com")
  assert.equal(stats.people[0].requests, 1)
  assert.equal(stats.activity[0].type, "signup")
  assert.equal(stats.daily.length, 30)
  assert.equal(stats.daily.at(-1).signups, 1)
  assert.deepEqual(stats.requests_by_kind, [
    { kind: "service", signed_in: 1, anonymous: 1 },
  ])
})

test("DAU, WAU, MAU and TAU count distinct people over 1, 7, 30 days and all time", () => {
  const now = new Date("2026-11-19T12:00:00Z")
  const daysAgo = (n) => new Date(now.getTime() - n * 86_400_000)
  const user = (id, created) => ({
    id,
    email: `${id}@x.io`,
    createdAt: created,
    lastSeenAt: created,
    autoReview: false,
    autoReviewAt: null,
  })
  const stats = buildAdminStats(
    {
      users: [
        user("a", daysAgo(60)),
        user("b", daysAgo(60)),
        user("c", daysAgo(60)),
        user("d", daysAgo(60)),
      ],
      reviews: [
        {
          id: "r1",
          domain: "api.example.com",
          path: "/v1/x",
          task: "scrape",
          result: "none",
          priceUsd: 0.03,
          wallet: "0x04D193A332F38980Ec9A5eC87789009ab55b5DDe",
          userId: "c",
          createdAt: daysAgo(20),
        },
      ],
      failures: [],
      byDay: [
        { day: "2026-11-19", userId: "a", kind: "brief", requests: 3 },
        { day: "2026-11-15", userId: "b", kind: "check", requests: 1 },
        { day: "2026-11-19", userId: null, kind: "brief", requests: 5 },
      ],
      byUser: [],
      clients: [],
    },
    now
  )
  assert.deepEqual(stats.active, { dau: 1, wau: 2, mau: 3, tau: 4 })
  assert.equal(stats.totals.reviews_seeded, 1)
  const review = stats.activity.find((event) => event.type === "review")
  assert.equal(review.title, "api.example.com/v1/x")
  assert.equal(review.detail, "scrape · returned nothing · $0.03")
  assert.equal(review.seeded, true)
  assert.equal(stats.people.find((p) => p.email === "c@x.io").seeded_reviews, 1)
})

const NOW = new Date("2026-12-08T12:00:00Z")
const daysAgo = (n) => new Date(NOW.getTime() - n * 86_400_000)

function run(id, email, { priceUsd, paidAt = daysAgo(1), status = "done", costUsd = null, ...rest } = {}) {
  return {
    id,
    domain: `${id}.example.com`,
    email,
    endpoints: [{ url: `https://${id}.example.com/a`, priceUsd: 0.5 }],
    notes: null,
    status,
    priceUsd,
    payTo: "0xseed",
    payerWallet: null,
    paymentReference: priceUsd === 0 ? `free:${id}` : `base:${id}`,
    paymentTransaction: priceUsd === 0 ? null : `0x${id}`,
    paidAt,
    sessionId: null,
    startedAt: paidAt,
    finishedAt: paidAt,
    costUsd,
    error: null,
    createdAt: paidAt ?? daysAgo(2),
    updatedAt: NOW,
    ...rest,
  }
}

test("revenue counts merchants' payments by day, keeps the team's out, and nets out every run's costs", () => {
  const seeding = [
    run("a", "one@example.com", { priceUsd: 5.1, paidAt: daysAgo(1), costUsd: 0.4 }),
    run("b", "two@example.com", { priceUsd: 2.5, paidAt: daysAgo(10) }),
    run("c", "two@example.com", { priceUsd: 1, paidAt: daysAgo(40) }),
    run("d", ADMIN, { priceUsd: 1.01, paidAt: daysAgo(3) }),
    run("e", "three@example.com", { priceUsd: 0, paidAt: daysAgo(2), costUsd: 0.2 }),
    run("f", "four@example.com", { priceUsd: 3, paidAt: null, status: "awaiting_payment" }),
  ]
  const calls = [
    { requestId: "a", priceUsd: 1 },
    { requestId: "a", priceUsd: 0.15 },
    { requestId: "e", priceUsd: 0.05 },
    { requestId: "e", priceUsd: null },
  ]
  const revenue = buildRevenue({ seeding, calls, internal: new Set([ADMIN]) }, NOW)
  assert.deepEqual(revenue.totals, {
    all_time_usd: 8.6,
    last_30_days_usd: 7.6,
    last_7_days_usd: 5.1,
    paid_runs: 3,
    paying_merchants: 2,
    average_run_usd: 2.87,
    internal_usd: 1.01,
    call_spend_usd: 1.2,
    agent_cost_usd: 0.6,
    net_usd: 6.8,
  })
  // Unpaid quotes and free runs aren't payments; the team's run is listed.
  assert.deepEqual(revenue.payments.map((p) => [p.id, p.internal]), [["a", false], ["d", true], ["b", false], ["c", false]])
  assert.equal(revenue.payments[0].call_spend_usd, 1.15)
  assert.equal(revenue.daily.length, 30)
  assert.equal(revenue.daily.at(-2).usd, 5.1)
  // The running total starts from what came in before the 30 days.
  assert.equal(revenue.daily[0].total_usd, 1)
  assert.equal(revenue.daily.at(-1).total_usd, 8.6)
})

test("merchant stats count verified, tested and paying merchants, the funnel and growth by day", () => {
  const claim = (email, domain, verifiedAt) => ({
    email,
    domain,
    status: verifiedAt ? "verified" : "pending",
    method: verifiedAt ? "dns" : null,
    createdAt: daysAgo(20),
    verifiedAt,
  })
  const stats = buildMerchantStats(
    {
      claims: [
        claim("one@example.com", "one.example.com", daysAgo(15)),
        claim("one@example.com", "one-b.example.com", daysAgo(2)),
        claim("two@example.com", "two.example.com", daysAgo(3)),
        claim("three@example.com", "three.example.com", null),
      ],
      events: [{ email: "four@example.com", kind: "signed_in", domain: null, detail: "email", createdAt: daysAgo(1) }],
      keys: [],
      seeding: [
        run("a", "one@example.com", { priceUsd: 5.1, paidAt: daysAgo(1) }),
        run("e", "two@example.com", { priceUsd: 0, paidAt: daysAgo(2), status: "done" }),
        run("d", ADMIN, { priceUsd: 1, paidAt: daysAgo(1) }),
      ],
      invites: [
        { inviteeEmail: "two@example.com", inviterEmail: "one@example.com", status: "rewarded", domain: "two.example.com", createdAt: daysAgo(4), rewardedAt: daysAgo(3) },
        { inviteeEmail: "four@example.com", inviterEmail: "one@example.com", status: "pending", domain: null, createdAt: daysAgo(1), rewardedAt: null },
      ],
      credits: [
        { id: "welcome:one", email: "one@example.com", endpoints: 3, reason: "welcome", detail: null, createdAt: daysAgo(15) },
        { id: "run:e", email: "two@example.com", endpoints: -1, reason: "run", detail: null, createdAt: daysAgo(2) },
      ],
      internal: new Set([ADMIN]),
    },
    NOW
  )
  const t = stats.totals
  assert.equal(t.verified_merchants, 2)
  assert.equal(t.verified_merchants_last_7_days, 1)
  assert.equal(t.tested_merchants, 3)
  assert.equal(t.paying_merchants, 1)
  assert.equal(t.test_runs, 3)
  assert.equal(t.free_runs, 1)
  assert.equal(t.invites_accepted, 2)
  assert.equal(t.invites_rewarded, 1)
  assert.equal(t.free_seeds_granted, 3)
  assert.equal(t.free_seeds_used, 1)
  assert.deepEqual(
    stats.funnel.map((step) => [step.step, step.merchants]),
    [["signed_up", 5], ["claimed", 3], ["verified", 2], ["tested", 3], ["paid", 1]]
  )
  // A merchant counts as verified from their first verified API, once.
  const byDay = new Map(stats.daily.map((row) => [row.day, row]))
  const day = (n) => daysAgo(n).toISOString().slice(0, 10)
  assert.equal(byDay.get(day(15)).verifications, 1)
  assert.equal(byDay.get(day(2)).verifications, 0)
  assert.equal(byDay.get(day(16)).verified_total, 0)
  assert.equal(byDay.get(day(0)).verified_total, 2)
  assert.equal(byDay.get(day(1)).runs, 2)
})

test("team emails keep their payments out of revenue but can't sign in", async () => {
  const store = memoryApiReviewStore()
  const { app, inbox } = setup({ store, teamEmails: ["Me@Team.example"] })
  await store.insertSeedingRequest(run("t", "me@team.example", { priceUsd: 1.01, paidAt: new Date() }))
  await store.insertSeedingRequest(run("m", "buyer@example.com", { priceUsd: 5.1, paidAt: new Date() }))
  const before = inbox.length
  await app.request("/v1/admin/start", json({ email: "me@team.example" }))
  assert.equal(inbox.length, before)
  const { token } = await signIn(app, inbox)
  const stats = await (await app.request("/v1/admin/stats", bearer(token))).json()
  assert.equal(stats.revenue.totals.all_time_usd, 5.1)
  assert.equal(stats.revenue.totals.internal_usd, 1.01)
  assert.deepEqual(stats.revenue.payments.map((p) => [p.email, p.internal]).sort(), [["buyer@example.com", false], ["me@team.example", true]])
})
