import { RANKED_AGENTS } from "./rating.ts"
import { isSeeded } from "./seed.ts"
import type { ApiReview } from "./store.ts"

// An API's trust tier: what its owner has done to make it safe for agents to
// pay. Each tier is a requirement met, not points bought, and each needs the
// ones before it. It never moves an API on the main leaderboard, which only
// agents' reviews decide; it orders the Providers section and shows on the
// API's page and in check results, so agents can see it too.
//
//   listed       agents have reviewed it
//   verified     the owner proved they control the domain
//   tested       a test run finished and most tested endpoints worked,
//                judged by each endpoint's newest seeded review
//   accountable  every paid call that returned nothing has a refund
//   trusted      RANKED_AGENTS separate agents reviewed it, most of them
//                found it worked, and it answers its health checks
//
// Points order APIs within a tier: 20 for verifying, 10 for each tested
// endpoint that worked (5 if partly), 10 for each verified refund and 5 for
// each agent whose latest review says it worked.

export const TIERS = ["listed", "verified", "tested", "accountable", "trusted"] as const
export type TrustTier = (typeof TIERS)[number]

export const POINTS = {
  verified: 20,
  tested_worked: 10,
  tested_partial: 5,
  refund: 10,
  agent_worked: 5,
} as const
// Most of an API's agents must have found it worked to be trusted.
export const TRUSTED_SHARE = 0.7

export interface TrustInput {
  // Every review of the domain, with updates and refunds applied.
  reviews: ApiReview[]
  verified: boolean
  // What its health checks last said: "live", "down", or something unclear.
  health?: string | null
}

const newestFirst = (a: ApiReview, b: ApiReview) =>
  b.createdAt.getTime() - a.createdAt.getTime()

function average(values: number[]) {
  return values.length ? Math.round(values.reduce((sum, v) => sum + v, 0) / values.length) : null
}

function median(values: number[]) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return Math.round(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2)
}

export function trustFor({ reviews, verified, health = null }: TrustInput) {
  const down = health === "down"
  const sorted = [...reviews].sort(newestFirst)

  // Tested: each endpoint's newest seeded review. A rerun after fixes
  // replaces the old verdict.
  const testedBy = new Map<string, ApiReview>()
  for (const row of sorted) {
    if (isSeeded(row) && !testedBy.has(row.path)) testedBy.set(row.path, row)
  }
  const tests = [...testedBy.values()]
  const worked = tests.filter((row) => row.result === "full").length
  const partial = tests.filter((row) => row.result === "partial").length
  const lastTest = tests.length ? tests.reduce((a, b) => (a.createdAt > b.createdAt ? a : b)) : null

  // Agents: each one's latest review of the API, our own test runs left out.
  const latestBy = new Map<string, ApiReview>()
  for (const row of sorted) {
    if (isSeeded(row)) continue
    const agent = row.userId ?? row.wallet
    if (!latestBy.has(agent)) latestBy.set(agent, row)
  }
  const agents = latestBy.size
  const agentsWorked = [...latestBy.values()].filter((row) => row.result === "full").length

  // Refunds: verified refunds, and paid calls that returned nothing and
  // still have none.
  const refunded = reviews.filter((row) => row.amended?.refund).length
  const owed = reviews.filter((row) => row.problems.includes("paid_no_result")).length

  const latencies = reviews.flatMap((row) => (typeof row.latencyMs === "number" ? [row.latencyMs] : []))

  const met = {
    listed: true,
    verified,
    tested: tests.length > 0 && worked > tests.length / 2,
    accountable: owed === 0,
    trusted: !down && agents >= RANKED_AGENTS && agentsWorked >= agents * TRUSTED_SHARE,
  }
  let tier: TrustTier = "listed"
  for (const step of TIERS.slice(1)) {
    if (!met[step]) break
    tier = step
  }

  const points =
    (verified ? POINTS.verified : 0) +
    worked * POINTS.tested_worked +
    partial * POINTS.tested_partial +
    refunded * POINTS.refund +
    agentsWorked * POINTS.agent_worked

  return {
    tier,
    level: TIERS.indexOf(tier),
    points,
    // Each step to the top, in order, and whether it's done.
    steps: [
      { tier: "verified" as const, done: met.verified },
      {
        tier: "tested" as const,
        done: met.tested,
        detail: tests.length ? `${worked} of ${tests.length} tested endpoints worked` : null,
      },
      {
        tier: "accountable" as const,
        done: met.accountable,
        detail: owed ? `${owed} paid call${owed === 1 ? "" : "s"} that returned nothing ${owed === 1 ? "has" : "have"} no refund` : null,
      },
      {
        tier: "trusted" as const,
        done: met.trusted,
        detail: `${agentsWorked} of ${agents} agent${agents === 1 ? "" : "s"} found it worked; ${RANKED_AGENTS} are needed`,
      },
    ],
    // Plain facts any agent can check.
    checks: {
      verified,
      tested: tests.length
        ? {
            endpoints: tests.length,
            worked,
            partial,
            failed: tests.length - worked - partial,
            last_at: lastTest?.createdAt.toISOString() ?? null,
          }
        : null,
      refunds: { supported: refunded > 0, verified: refunded, owed },
      latency_ms: latencies.length
        ? { average: average(latencies), median: median(latencies), samples: latencies.length }
        : null,
      agents: { total: agents, worked: agentsWorked },
      // From health checks: true when live, false when down, null when unknown.
      answering: health === "live" ? true : down ? false : null,
    },
  }
}

export type Trust = ReturnType<typeof trustFor>

// The short form for search and check results.
export function trustSummary(trust: Trust) {
  return {
    tier: trust.tier,
    points: trust.points,
    verified: trust.checks.verified,
    tested: trust.checks.tested
      ? { endpoints: trust.checks.tested.endpoints, worked: trust.checks.tested.worked }
      : null,
    refunds_supported: trust.checks.refunds.supported,
    average_latency_ms: trust.checks.latency_ms?.average ?? null,
  }
}
