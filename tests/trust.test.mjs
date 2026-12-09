import assert from "node:assert/strict"
import { test } from "node:test"
import { trustFor, trustSummary } from "../server/src/v1/trust.ts"

// Trust tiers: what an API's owner has done to make it safe to pay.

const SEED = "0xa076f02e715037e2115c3cd7b227d27344546c40"
let n = 0
function review({ path = "/a", result = "full", seeded = false, agent, at = 1, problems = [], latency = null, refund = false } = {}) {
  n += 1
  return {
    id: `r${n}`,
    domain: "api.example.com",
    path,
    task: "other",
    result,
    problems,
    wallet: seeded ? SEED : `0x${String(n).padStart(40, "1")}`,
    userId: seeded ? "seed" : (agent ?? `agent${n}`),
    latencyMs: latency,
    createdAt: new Date(Date.UTC(2026, 11, at)),
    ...(refund && { amended: { original: {}, updatedAt: null, updates: 0, refund: { reviewId: `r${n}` } } }),
  }
}

test("tiers climb one requirement at a time", () => {
  const listed = trustFor({ reviews: [review()], verified: false })
  assert.equal(listed.tier, "listed")

  // Verified, but tested needs a test run: Accountable alone doesn't skip it.
  assert.equal(trustFor({ reviews: [review()], verified: true }).tier, "verified")

  const tested = trustFor({ reviews: [review({ seeded: true, path: "/a" }), review({ seeded: true, path: "/b" })], verified: true })
  assert.equal(tested.tier, "accountable")
  assert.equal(tested.checks.tested.worked, 2)
})

test("only each endpoint's newest test counts, so a rerun after fixes lifts the tier", () => {
  const before = [
    review({ seeded: true, path: "/a", result: "none", at: 1 }),
    review({ seeded: true, path: "/b", result: "partial", at: 1 }),
  ]
  const failed = trustFor({ reviews: before, verified: true })
  assert.equal(failed.tier, "verified")
  assert.equal(failed.steps[1].detail, "0 of 2 tested endpoints worked")

  const rerun = [...before, review({ seeded: true, path: "/a", result: "full", at: 3 }), review({ seeded: true, path: "/b", result: "full", at: 3 })]
  const fixed = trustFor({ reviews: rerun, verified: true })
  assert.equal(fixed.checks.tested.endpoints, 2)
  assert.equal(fixed.checks.tested.worked, 2)
  assert.equal(fixed.tier, "accountable")
})

test("a paid call that returned nothing blocks Accountable until it's refunded", () => {
  const tests = [review({ seeded: true })]
  const owed = trustFor({ reviews: [...tests, review({ result: "none", problems: ["paid_no_result"] })], verified: true })
  assert.equal(owed.tier, "tested")
  assert.equal(owed.checks.refunds.owed, 1)
  assert.equal(owed.checks.refunds.supported, false)

  // Refunded: the problem is cleared when the refund is applied.
  const refunded = trustFor({ reviews: [...tests, review({ result: "none", refund: true })], verified: true })
  assert.equal(refunded.tier, "accountable")
  assert.equal(refunded.checks.refunds.supported, true)
  assert.equal(refunded.checks.refunds.verified, 1)
})

test("Trusted needs three real agents, most of them happy, and the API answering", () => {
  const tests = [review({ seeded: true })]
  const agents = [review({ agent: "a" }), review({ agent: "b" }), review({ agent: "c" })]
  assert.equal(trustFor({ reviews: [...tests, ...agents], verified: true, health: "live" }).tier, "trusted")
  // Our own test runs never count as agents.
  assert.equal(trustFor({ reviews: [...tests, review({ seeded: true, path: "/b" }), review({ seeded: true, path: "/c" }), ...agents.slice(0, 2)], verified: true }).tier, "accountable")
  // Down: not trusted.
  assert.equal(trustFor({ reviews: [...tests, ...agents], verified: true, health: "down" }).tier, "accountable")
  // Each agent's latest review is what counts.
  const soured = [...agents, review({ agent: "a", result: "none", at: 5 }), review({ agent: "b", result: "none", at: 5 })]
  const t = trustFor({ reviews: [...tests, ...soured], verified: true })
  assert.deepEqual(t.checks.agents, { total: 3, worked: 1 })
  assert.equal(t.tier, "accountable")
})

test("points and public checks add up, and the summary carries them", () => {
  const trust = trustFor({
    reviews: [
      review({ seeded: true, path: "/a", latency: 1000 }),
      review({ seeded: true, path: "/b", result: "partial", latency: 3000 }),
      review({ agent: "a", latency: 2000 }),
      review({ agent: "b", result: "none", refund: true }),
    ],
    verified: true,
    health: "live",
  })
  // 20 verified + 10 + 5 tested + 10 refund + 5 for agent a.
  assert.equal(trust.points, 50)
  assert.deepEqual(trust.checks.latency_ms, { average: 2000, median: 2000, samples: 3 })
  assert.equal(trust.checks.answering, true)
  // One of two tested endpoints worked, which isn't most: still Verified.
  assert.deepEqual(trustSummary(trust), {
    tier: "verified",
    points: 50,
    verified: true,
    tested: { endpoints: 2, worked: 1 },
    refunds_supported: true,
    average_latency_ms: 2000,
  })
})
