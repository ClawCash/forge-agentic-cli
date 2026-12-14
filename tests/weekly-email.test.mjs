import assert from "node:assert/strict"
import { test } from "node:test"
import {
  renderWeeklyEmail,
  weekRange,
  weeklyHeadline,
  weeklyKind,
} from "../server/src/v1/weekly-email.ts"

// The weekly merchant email: the subject leads with whatever moved most, fits
// a phone's lock screen, and agent text can't break the HTML.

const assets = { logo: "https://402reviews.xyz/email/logo.png", logoDark: "https://402reviews.xyz/email/logo-dark.png" }

const report = (over = {}) => ({
  api: { domain: "skycast.clawca.sh", name: "skycast" },
  category: "weather API",
  week: { start: "2026-12-07", end: "2026-12-13" },
  tries: 10,
  picks: 3,
  headToHead: [
    { rival: { domain: "nimbus.clawca.sh" }, side: "won", count: 3, reason: "nimbus wasn't answering." },
    { rival: { domain: "cloudcast.example" }, side: "lost", count: 4, reason: "Lists a 5-day forecast." },
    { rival: { domain: "agent-data-api-ui1c.onrender.com" }, side: "lost", count: 3, reason: "skycast didn't come up." },
  ],
  fixes: [{ title: "Test `/forecast`", detail: "Your free seed covers it.", lost: 4 }],
  newReviews: { count: 0 },
  links: { dashboard: "https://providers.402reviews.xyz/?api=skycast.clawca.sh", unsubscribe: "https://example.test/stop" },
  ...over,
})
const last = (picks, beatBy = ["cloudcast.example", "agent-data-api-ui1c.onrender.com"]) => ({ lastWeek: { tries: 10, picks, beatBy } })

test("the story follows what moved most, in order", () => {
  assert.equal(weeklyKind(report()), "first")
  assert.equal(weeklyKind(report({ picks: 10, ...last(4) })), "sweep")
  assert.equal(weeklyKind(report({ picks: 5, ...last(3) })), "gained")
  assert.equal(weeklyKind(report({ picks: 3, ...last(5) })), "lost")
  assert.equal(weeklyKind(report({ picks: 3, ...last(3, ["agent-data-api-ui1c.onrender.com"]) })), "rival")
  assert.equal(weeklyKind(report({ picks: 3, ...last(3), newReviews: { count: 1, stars: 5 } })), "review")
  assert.equal(weeklyKind(report({ picks: 3, ...last(4) })), "steady")
  // Last week is scaled to this week's number of tries.
  assert.equal(weeklyKind(report({ tries: 20, picks: 6, lastWeek: { tries: 10, picks: 3, beatBy: [] } })), "rival")
})

test("subjects lead with the API's name and fit a lock screen", () => {
  assert.equal(weeklyHeadline(report({ ...last(6) })).subject, "skycast lost 7 of 10 agent picks")
  assert.equal(weeklyHeadline(report({ ...last(6) })).preview, "4 went to cloudcast.example. Here's why, and the fix.")
  assert.equal(weeklyHeadline(report({ picks: 6, ...last(3) })).subject, "skycast won 3 more agent picks")
  assert.equal(
    weeklyHeadline(report({ ...last(3, []) })).subject,
    "cloudcast.example beat skycast 4 times"
  )
  const long = { api: { domain: "agent-data-api-ui1c.onrender.com", name: "agent-data-api-ui1c-weather" } }
  assert.equal(weeklyHeadline(report({ ...long, ...last(6) })).subject, "Your API lost 7 of 10 agent picks")
  assert.equal(weeklyHeadline(report(long)).subject, "Agents picked your API 3 of 10 times")
  for (const over of [{}, last(6), last(1), last(3, []), { picks: 10, ...last(3) }])
    assert.ok(weeklyHeadline(report({ ...long, ...over })).subject.length <= 40)
})

test("agent text is escaped and the email has one call to action", () => {
  const email = renderWeeklyEmail(
    report({
      headToHead: [{ rival: { domain: "evil.test" }, side: "lost", count: 2, reason: '<img src=x onerror="alert(1)">' }],
    }),
    assets
  )
  assert.ok(!email.html.includes("<img src=x"))
  assert.ok(email.html.includes("&lt;img src=x"))
  assert.equal(email.html.match(/class="btn"/g).length, 1)
  assert.ok(email.html.includes(">Fix this issue</a>"))
  assert.ok(email.text.includes("Fix this issue: https://providers.402reviews.xyz/?api=skycast.clawca.sh"))
  assert.ok(email.text.includes("Stop weekly emails: https://example.test/stop"))
  assert.ok(!email.html.includes("pick rate") && !email.text.includes("pick rate"))
})

test("a week with no head to heads is not sent", () => {
  assert.throws(() => weeklyHeadline(report({ tries: 0, picks: 0 })))
})

test("week ranges read naturally", () => {
  assert.equal(weekRange("2026-12-07", "2026-12-13"), "Dec 7 – 13")
  assert.equal(weekRange("2026-11-30", "2026-12-06"), "Nov 30 – Dec 6")
  assert.equal(weekRange("2026-12-28", "2027-01-03"), "Dec 28, 2026 – Jan 3, 2027")
})
