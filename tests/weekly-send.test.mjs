import assert from "node:assert/strict"
import { test } from "node:test"
import { HEAD_TO_HEAD_ASKS } from "../server/src/v1/head-to-head-tasks.ts"
import { memoryApiReviewStore } from "../server/src/v1/store.ts"
import {
  inSendWindow,
  resendWeeklyMailer,
  sendWeek,
  shortName,
  weeklyEmailRoutes,
  weeklyEmailsFromEnv,
  weeklyReport,
} from "../server/src/v1/weekly-send.ts"

// The weekly email goes to each verified API's owner once a week, built from
// that week's finished head to heads, with a one-click unsubscribe.

const WEEK = "2026-12-14"
const LAST = "2026-12-07"
const MONDAY_3PM = new Date("2026-12-14T15:00:00Z")
const SKY = "https://skycast.example/weather"
const RAIN = "https://rainapi.example/forecast"
const OWNER = "owner@skycast.example"

// Ten weather tries: skycast picked `picks` times, rainapi the rest.
async function saveWeek(store, week, picks, count = HEAD_TO_HEAD_ASKS.weather.length) {
  for (let n = 0; n < count; n++) {
    const won = n < picks
    await store.saveHeadToHead({
      id: `${week}-${n}`,
      task: "weather",
      week,
      promptId: `weather-${n + 1}`,
      prompt: "ask",
      model: "fake",
      candidates: [SKY, RAIN],
      pick: won ? SKY : RAIN,
      runnerUp: won ? RAIN : SKY,
      reason: won ? "Cheaper and reviewed." : "Has a multi-day forecast.",
      passedOver: won
        ? [{ url: RAIN, code: "pricier", why: "Costs more." }]
        : [{ url: SKY, code: "not_for_task", why: "Listing only covers current weather." }],
      inputTokens: 1,
      outputTokens: 1,
    })
  }
}

async function claim(store, domain, email, status = "verified") {
  await store.saveClaim({
    id: `claim-${domain}`,
    domain,
    email,
    code: "code",
    status,
    method: status === "verified" ? "dns" : null,
    lastError: null,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    checkedAt: null,
    verifiedAt: status === "verified" ? new Date("2026-12-01T00:00:00Z") : null,
  })
}

let reviewNumber = 0
async function review(store, at, over = {}) {
  reviewNumber += 1
  const row = await store.insert({
    id: `rev-${reviewNumber}`,
    domain: "skycast.example",
    path: "/weather",
    url: SKY,
    task: "weather",
    language: null,
    format: null,
    result: "full",
    listing: "accurate",
    satisfaction: "satisfied",
    satisfactionFrom: "agent",
    problems: [],
    checked: null,
    payAgain: "yes",
    tries: 1,
    taskDescription: null,
    promised: "Current weather",
    delivered: "Temperature, wind and humidity for the city",
    note: null,
    noteStatus: "none",
    wallet: `0x${String(reviewNumber).padStart(40, "2")}`,
    network: "base",
    paymentReference: `pay-${reviewNumber}`,
    asset: "usdc",
    amountAtomic: "1000",
    priceUsd: 0.001,
    paidAt: at,
    proofMethod: "tx",
    userId: `agent-${reviewNumber}`,
    outputHash: null,
    outputStatus: 200,
    outputType: "application/json",
    outputBytes: 100,
    advertisedFields: null,
    outputShape: null,
    latencyMs: 300,
    ...over,
  })
  row.createdAt = at
  return row
}

async function setup() {
  const store = memoryApiReviewStore()
  await claim(store, "skycast.example", OWNER)
  await claim(store, "pending.example", "someone@pending.example", "pending")
  await saveWeek(store, WEEK, 6)
  return store
}

function fakeSend({ failFirst = false } = {}) {
  const sent = []
  let calls = 0
  const send = async (message) => {
    calls += 1
    if (failFirst && calls === 1) throw new Error("Resend returned HTTP 500")
    sent.push(message)
  }
  return { sent, send }
}

const sendDeps = (store, send, over = {}) => ({
  store,
  send,
  apiUrl: "https://api.402reviews.example",
  now: () => MONDAY_3PM,
  pauseMs: 0,
  ...over,
})

test("an API with no profile name goes by its domain's first real label", () => {
  assert.equal(shortName("skycast.clawca.sh"), "skycast")
  assert.equal(shortName("api.kadec0.xyz"), "kadec0")
  assert.equal(shortName("agent-data-tools.revmesh2074.workers.dev"), "agent-data-tools")
  assert.equal(shortName("localhost"), "localhost")
})

test("sends from Monday 14:00 UTC through Tuesday", () => {
  assert.equal(inSendWindow(WEEK, new Date("2026-12-14T13:59:00Z")), false)
  assert.equal(inSendWindow(WEEK, new Date("2026-12-14T14:00:00Z")), true)
  assert.equal(inSendWindow(WEEK, new Date("2026-12-15T23:59:00Z")), true)
  assert.equal(inSendWindow(WEEK, new Date("2026-12-16T00:00:00Z")), false)
})

test("a report covers the finished category, last week's picks, new reviews and trust", async () => {
  const store = await setup()
  await saveWeek(store, LAST, 3)
  await store.saveMerchantProfile({
    domain: "rainapi.example",
    name: "RainAPI",
    description: null,
    docsUrl: null,
    specUrl: null,
    pricingUrl: null,
    contactEmail: null,
    updatedBy: "x@rainapi.example",
  })
  await review(store, new Date("2026-12-10T12:00:00Z"))
  await review(store, new Date("2026-11-20T12:00:00Z"))
  const rows = {
    thisWeek: await store.headToHeads({ weeks: [WEEK] }),
    lastWeek: await store.headToHeads({ weeks: [LAST] }),
  }
  const report = await weeklyReport(store, "skycast.example", WEEK, rows)
  assert.equal(report.category, "weather API")
  assert.deepEqual(report.week, { start: "2026-12-07", end: "2026-12-13" })
  assert.equal(report.tries, 10)
  assert.equal(report.picks, 6)
  assert.deepEqual(report.lastWeek, { tries: 10, picks: 3, beatBy: ["rainapi.example"] })
  const lost = report.headToHead.find((row) => row.side === "lost")
  assert.deepEqual(lost.rival, { domain: "rainapi.example", name: "RainAPI" })
  // Only the review from the report's week counts as new.
  assert.equal(report.newReviews.count, 1)
  assert.equal(report.newReviews.stars, 5)
  assert.equal(report.newReviews.quote, "Temperature, wind and humidity for the city")
  assert.equal(report.trust.tier, "verified")
  assert.equal(report.trust.next, "tested")
  assert.equal(await weeklyReport(store, "elsewhere.example", WEEK, rows), null)
})

test("a category whose head to heads aren't all done yet has no report", async () => {
  const store = memoryApiReviewStore()
  await saveWeek(store, WEEK, 6, 9)
  const rows = { thisWeek: await store.headToHeads({ weeks: [WEEK] }), lastWeek: [] }
  assert.equal(await weeklyReport(store, "skycast.example", WEEK, rows), null)
})

test("each verified owner gets one email a week, with one-click unsubscribe", async () => {
  const store = await setup()
  const { sent, send } = fakeSend()
  const counts = await sendWeek(sendDeps(store, send), WEEK)
  assert.deepEqual(counts, { sent: 1, failed: 0, off: 0, already: 0, none: 0 })
  assert.equal(sent.length, 1)
  const [email] = sent
  assert.equal(email.to, OWNER)
  assert.equal(email.subject, "Agents picked skycast 6 of 10 times")
  assert.match(email.html, /providers\.402reviews\.xyz\/\?api=skycast\.example/)
  const link = /https:\/\/api\.402reviews\.example\/v1\/weekly\/unsubscribe\?t=([\w-]+)/.exec(email.html)
  assert.ok(link, "the email links to unsubscribe")
  assert.ok(!link[0].includes("owner"), "the link never carries the address")
  assert.equal(email.headers["List-Unsubscribe"], `<${link[0]}>`)
  assert.equal(email.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click")
  assert.match(email.text, /Stop weekly emails: https:\/\/api\.402reviews\.example/)

  // Hourly reruns send nothing more.
  const again = await sendWeek(sendDeps(store, send), WEEK)
  assert.equal(again.already, 1)
  assert.equal(sent.length, 1)
  const [logged] = await store.weeklyEmailSends(WEEK)
  assert.equal(logged.status, "sent")
  assert.equal(logged.kind, "first")
})

test("nothing goes out before Monday 14:00 or after Tuesday", async () => {
  const store = await setup()
  const { sent, send } = fakeSend()
  assert.equal(await sendWeek(sendDeps(store, send, { now: () => new Date("2026-12-14T09:00:00Z") }), WEEK), null)
  assert.equal(await sendWeek(sendDeps(store, send, { now: () => new Date("2026-12-17T15:00:00Z") }), WEEK), null)
  assert.equal(sent.length, 0)
})

test("a failed send is retried on the next run, with the same idempotency key", async () => {
  const store = await setup()
  const { sent, send } = fakeSend({ failFirst: true })
  const first = await sendWeek(sendDeps(store, send), WEEK)
  assert.equal(first.failed, 1)
  assert.equal(sent.length, 0)
  const second = await sendWeek(sendDeps(store, send), WEEK)
  assert.equal(second.sent, 1)
  assert.match(sent[0].idempotencyKey, /^weekly-[0-9a-f]{40}$/)
})

test("preview sends each report to the admins instead of the owner", async () => {
  const store = await setup()
  const { sent, send } = fakeSend()
  await sendWeek(sendDeps(store, send, { previewTo: ["admin@402reviews.example"] }), WEEK)
  assert.deepEqual(sent.map((email) => email.to), ["admin@402reviews.example"])
  // Turning it on later that week still reaches the owner.
  await sendWeek(sendDeps(store, send), WEEK)
  assert.deepEqual(sent.map((email) => email.to), ["admin@402reviews.example", OWNER])
})

test("unsubscribing asks first, then stops next week's email, and can be undone", async () => {
  const store = await setup()
  const { sent, send } = fakeSend()
  await sendWeek(sendDeps(store, send), WEEK)
  const token = /unsubscribe\?t=([\w-]+)/.exec(sent[0].html)[1]
  const app = weeklyEmailRoutes({ store })

  const ask = await app.request(`/unsubscribe?t=${token}`)
  assert.equal(ask.status, 200)
  const askPage = await ask.text()
  assert.match(askPage, /Stop weekly emails\?/)
  assert.match(askPage, /method="post"/)
  // Opening the link alone changes nothing.
  assert.equal((await store.weeklyEmailPrefByToken(token)).offAt, null)

  // One-click unsubscribe from the mail app.
  const off = await app.request(`/unsubscribe?t=${token}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "List-Unsubscribe=One-Click",
  })
  assert.equal(off.status, 200)
  assert.match(await off.text(), /Weekly emails are off/)
  assert.ok((await store.weeklyEmailPrefByToken(token)).offAt)

  await saveWeek(store, "2026-12-21", 7)
  const next = await sendWeek(sendDeps(store, send, { now: () => new Date("2026-12-21T15:00:00Z") }), "2026-12-21")
  assert.equal(next.off, 1)
  assert.equal(sent.length, 1)

  const on = await app.request(`/resubscribe?t=${token}`, { method: "POST" })
  assert.match(await on.text(), /back on/)
  const after = await sendWeek(sendDeps(store, send, { now: () => new Date("2026-12-21T16:00:00Z") }), "2026-12-21")
  assert.equal(after.sent, 1)

  const bad = await app.request("/unsubscribe?t=nope")
  assert.equal(bad.status, 404)
})

test("Resend gets the HTML, text, headers and idempotency key", async () => {
  const calls = []
  const fetcher = async (url, init) => {
    calls.push({ url, init })
    return new Response("{}", { status: 200 })
  }
  const send = resendWeeklyMailer({ RESEND_API_KEY: "re_test", RESEND_FROM_EMAIL: "hello@402reviews.example" }, fetcher)
  await send({ to: OWNER, subject: "s", html: "<p>h</p>", text: "t", headers: { "List-Unsubscribe": "<u>" }, idempotencyKey: "weekly-1" })
  const body = JSON.parse(calls[0].init.body)
  assert.equal(calls[0].url, "https://api.resend.com/emails")
  assert.equal(calls[0].init.headers["Idempotency-Key"], "weekly-1")
  assert.equal(body.from, "402reviews <hello@402reviews.example>")
  assert.equal(body.html, "<p>h</p>")
  assert.equal(body.text, "t")
  assert.deepEqual(body.headers, { "List-Unsubscribe": "<u>" })

  const failing = resendWeeklyMailer(
    { RESEND_API_KEY: "re_test", RESEND_FROM_EMAIL: "hello@402reviews.example" },
    async () => new Response("rate limited", { status: 429 })
  )
  await assert.rejects(failing({ to: OWNER, subject: "s", html: "", text: "", headers: {}, idempotencyKey: "k" }), /HTTP 429/)
  assert.equal(resendWeeklyMailer({}), null)
})

test("WEEKLY_EMAILS turns sending on, or to admins only in preview", async () => {
  const store = memoryApiReviewStore()
  const { send } = fakeSend()
  const deps = { store, apiUrl: "https://api.402reviews.example", send }
  assert.equal(weeklyEmailsFromEnv({}, deps), null)
  assert.equal(weeklyEmailsFromEnv({ WEEKLY_EMAILS: "off" }, deps), null)
  assert.equal(weeklyEmailsFromEnv({ WEEKLY_EMAILS: "yes" }, deps), null)
  assert.equal(weeklyEmailsFromEnv({ WEEKLY_EMAILS: "preview" }, deps), null)
  assert.equal(typeof weeklyEmailsFromEnv({ WEEKLY_EMAILS: "preview", ADMIN_EMAILS: "a@b.example" }, deps), "function")
  assert.equal(typeof weeklyEmailsFromEnv({ WEEKLY_EMAILS: "on" }, deps), "function")
  assert.equal(weeklyEmailsFromEnv({ WEEKLY_EMAILS: "on" }, { store, apiUrl: "x" }), null)
})
