import assert from "node:assert/strict"
import { test } from "node:test"
import {
  candidateCard,
  headToHeadScheduler,
  headToHeadSummary,
  headToHeadTasks,
  previousWeek,
  runWeek,
  shuffled,
  storeCandidates,
  weekOf,
  weeklyPicks,
} from "../server/src/v1/head-to-head.ts"
import { memoryApiReviewStore } from "../server/src/v1/store.ts"
import { renderWeeklyEmail } from "../server/src/v1/weekly-email.ts"

// Weekly head to heads: an agent picks the API it would pay for first, for ten
// tasks per category, and merchants' weekly emails are built from the picks.

const SKY = "https://skycast.clawca.sh/weather"
const SKY_FORECAST = "https://skycast.clawca.sh/forecast"
const STABLE = "https://cloudcast.example/api/weather"
const NIMBUS = "https://nimbus.clawca.sh/weather"
const WEEK = "2026-12-14"

const check = async (urls) =>
  urls.map((url) =>
    url === SKY_FORECAST
      ? { url, reviews: 0, price_usd: 0.002, health: { status: "live" } }
      : {
          url,
          reviews: 2,
          buyers: 2,
          stars: 4.5,
          works_for_task: 0.85,
          price_usd: url === SKY ? 0.001 : 0.004,
          typical_latency_ms: 1361,
          listing_accuracy: { accurate: 2, overstated: 0, misleading: 0 },
          promised_vs_delivered: [{ promised: `Weather from ${new URL(url).hostname}`, delivered: "All fields present" }],
          health: { status: url === NIMBUS ? "down" : "live" },
        }
  )

// Picks skycast for current weather and cloudcast for forecasts, passing
// over skycast's unreviewed /forecast.
function fakePicker(calls = []) {
  return async ({ ask, cards }) => {
    calls.push({ ask, cards })
    const forecast = /forecast|weekend|hourly|tomorrow/i.test(ask)
    const pick = forecast ? STABLE : SKY
    const others = [SKY, SKY_FORECAST, STABLE, NIMBUS].filter((url) => url !== pick)
    return {
      model: "fake",
      inputTokens: 100,
      outputTokens: 20,
      output: {
        pick,
        reason: forecast ? "Lists a multi-day forecast with reviews." : "Cheapest, and reviewed.",
        runner_up: forecast ? SKY : STABLE,
        passed_over: others.map((url) => ({
          url,
          code: url === SKY_FORECAST ? "no_reviews" : url === NIMBUS ? "down" : forecast ? "not_for_task" : "pricier",
          why: url === SKY_FORECAST ? "No reviews yet." : url === SKY ? "Listing only covers current weather." : "Costs more.",
        })),
      },
    }
  }
}

const deps = (over = {}) => {
  const store = memoryApiReviewStore()
  const lines = []
  return {
    store,
    lines,
    deps: {
      candidates: async (task) => (task === "weather" ? [SKY, SKY_FORECAST, STABLE, NIMBUS] : ["https://only.one/news"]),
      check,
      pick: fakePicker(),
      store,
      log: (line) => lines.push(line),
      ...over,
    },
  }
}

test("weeks start on Monday, in UTC", () => {
  assert.equal(weekOf(new Date("2026-12-14T09:00:00Z")), "2026-12-14")
  assert.equal(weekOf(new Date("2026-12-20T23:59:00Z")), "2026-12-14")
  assert.equal(weekOf(new Date("2026-12-12T12:00:00Z")), "2026-12-07")
  assert.equal(previousWeek("2026-12-14"), "2026-12-07")
})

test("each task is asked once a week, over every reviewed API, in a shuffled order", async () => {
  const calls = []
  const { store, lines, deps: d } = deps({ pick: fakePicker(calls) })
  await runWeek(d, WEEK, ["weather", "news"])
  const rows = await store.headToHeads({ weeks: [WEEK] })
  assert.equal(rows.length, 10)
  assert.ok(rows.every((row) => row.task === "weather" && row.candidates.length === 4))
  assert.ok(lines.some((line) => line.includes("news has fewer than 2 reviewed APIs")))
  // Every API is shown, but not always in the same order.
  assert.equal(new Set(rows.map((row) => row.candidates.join(" "))).size > 1, true)
  assert.deepEqual(shuffled([SKY, STABLE, NIMBUS], "a"), shuffled([NIMBUS, SKY, STABLE], "a"))
  // The agent sees what /v1/check says about each API.
  assert.ok(calls[0].cards.includes("Reviews: none yet"))
  assert.ok(calls[0].cards.includes("4.5/5 from 2 agents, about 85% likely to work"))
  assert.ok(calls[0].cards.includes("health check: down"))
  // Running again asks nothing new.
  await runWeek(d, WEEK, ["weather"])
  assert.equal(calls.length, 10)
})

test("a failed try is retried on the next run, and a made-up pick isn't kept", async () => {
  let failOnce = true
  const picker = fakePicker()
  const { store, lines, deps: d } = deps({
    pick: async (input) => {
      if (input.ask.includes("Tokyo") && failOnce) {
        failOnce = false
        throw new Error("overloaded")
      }
      if (input.ask.includes("Berlin")) return { ...(await picker(input)), output: { pick: "https://evil.test/x", reason: "r", runner_up: "none", passed_over: [{ url: "https://evil.test/y", code: "other", why: "w" }] } }
      return picker(input)
    },
  })
  await runWeek(d, WEEK, ["weather"])
  assert.equal((await store.headToHeads({ weeks: [WEEK] })).length, 9)
  assert.ok(lines.some((line) => line.includes("failed, will retry: overloaded")))
  await runWeek(d, WEEK, ["weather"])
  const rows = await store.headToHeads({ weeks: [WEEK] })
  assert.equal(rows.length, 10)
  const berlin = rows.find((row) => row.prompt.includes("Berlin"))
  assert.equal(berlin.pick, null)
  assert.equal(berlin.runnerUp, null)
  assert.deepEqual(berlin.passedOver, [])
})

test("an API's week: picks, matchups with the agents' reasons, and fixes", async () => {
  const { store, deps: d } = deps()
  await runWeek(d, WEEK, ["weather"])
  const rows = await store.headToHeads({ weeks: [WEEK], task: "weather" })
  const summary = headToHeadSummary(rows, "skycast.clawca.sh")
  const forecasts = rows.filter((row) => row.pick === STABLE).length
  assert.equal(summary.tries, 10)
  assert.equal(summary.picks, 10 - forecasts)
  assert.deepEqual(
    summary.headToHead.map(({ side, rival, count }) => [side, rival.domain, count]).sort(),
    [["lost", "cloudcast.example", forecasts], ["won", "cloudcast.example", 10 - forecasts]].sort()
  )
  const lost = summary.headToHead.find((row) => row.side === "lost")
  assert.equal(lost.reason, "Listing only covers current weather.")
  assert.deepEqual(summary.beatBy, ["cloudcast.example"])
  // Losses point at what to fix, biggest first.
  assert.deepEqual(
    summary.fixes.map((fix) => [fix.title, fix.lost]),
    [
      ["Agents needed something `/weather` doesn't do", forecasts],
      ["Get `/forecast` reviewed", forecasts],
    ]
  )
  assert.match(summary.fixes[0].detail, /^Agents said: “Listing only covers current weather\.” If another of your endpoints does it/)
  // An API that wasn't in a category's head to heads has no tries there.
  assert.equal(headToHeadSummary(rows, "other.example").tries, 0)
})

test("the picks become the weekly email", async () => {
  const { store, deps: d } = deps()
  await runWeek(d, "2026-12-07", ["weather"])
  await runWeek(d, WEEK, ["weather"])
  const [thisWeek, lastWeek] = await Promise.all([
    store.headToHeads({ weeks: [WEEK], task: "weather" }),
    store.headToHeads({ weeks: ["2026-12-07"], task: "weather" }),
  ])
  const picks = weeklyPicks("skycast.clawca.sh", thisWeek, lastWeek)
  assert.equal(picks.lastWeek.tries, 10)
  const email = renderWeeklyEmail(
    {
      api: { domain: "skycast.clawca.sh", name: "skycast" },
      category: "weather API",
      week: { start: "2026-12-07", end: "2026-12-13" },
      ...picks,
      newReviews: { count: 0 },
      links: { dashboard: "https://providers.402reviews.xyz/", unsubscribe: "https://example.test/stop" },
    },
    { logo: "https://402reviews.xyz/email/logo.png", logoDark: "https://402reviews.xyz/email/logo-dark.png" }
  )
  assert.match(email.subject, /skycast/)
  assert.ok(email.html.includes("cloudcast.example"))
  assert.ok(email.html.includes("Get <span"))
})

test("candidates are the endpoints reviewed for the task, most reviewed first", async () => {
  const rows = [
    { domain: "a.test", path: "/x" },
    { domain: "b.test", path: "/y" },
    { domain: "b.test", path: "/y" },
  ]
  assert.deepEqual(await storeCandidates({ listByTask: async () => rows })("weather"), ["https://b.test/y", "https://a.test/x"])
  assert.match(candidateCard({ url: "https://a.test/x" }), /Listing: no description\n {2}Reviews: none yet\n {2}price unknown · speed unknown/)
})

test("the schedule runs the current week from Monday 05:00 UTC, one run at a time", async () => {
  const runs = []
  let release
  const scheduler = headToHeadScheduler({
    now: () => clock,
    run: (week) => {
      runs.push(week)
      return new Promise((resolve) => (release = resolve))
    },
  })
  let clock = new Date("2026-12-14T04:59:00Z")
  await scheduler.tick()
  assert.deepEqual(runs, [])
  clock = new Date("2026-12-14T05:00:00Z")
  const first = scheduler.tick()
  await scheduler.tick()
  assert.deepEqual(runs, [WEEK])
  release()
  await first
  clock = new Date("2026-12-16T10:00:00Z")
  void scheduler.tick()
  assert.deepEqual(runs, [WEEK, WEEK])
  release()
})

test("HEAD_TO_HEADS names the categories, and is off when unset", () => {
  assert.deepEqual(headToHeadTasks(undefined), [])
  assert.deepEqual(headToHeadTasks("weather, news, nope"), ["weather", "news"])
  assert.equal(headToHeadTasks("all").length, 12)
})

test("speed is ranked against the other APIs agents could pick in the category", async () => {
  const { speedRank } = await import("../server/src/v1/head-to-head.ts")
  const rows = [
    { domain: "me.example", latencyMs: 1400 },
    { domain: "me.example", latencyMs: 1600 },
    { domain: "slow.example", latencyMs: 3000 },
    { domain: "slower.example", latencyMs: 5000 },
    { domain: "fast.example", latencyMs: 800 },
    { domain: "fast.example", latencyMs: null },
    // Not one of this week's rivals, so it doesn't count.
    { domain: "elsewhere.example", latencyMs: 9000 },
  ]
  const rivals = new Set(["slow.example", "slower.example", "fast.example"])
  assert.deepEqual(speedRank(rows, "me.example", rivals), { ms: 1500, faster_than: 2, compared: 3 })
  assert.equal(speedRank(rows, "unmeasured.example", rivals), null)
  assert.equal(speedRank([{ domain: "me.example", latencyMs: 1000 }], "me.example", rivals), null)
})
