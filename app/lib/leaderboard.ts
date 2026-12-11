import { API_URL, SERVER_API_URL } from "@/lib/links"

export interface DomainHealth {
  status: string
  checked_at: string
}

// Ranked: at least three separate agents, and answering. Early: fewer agents,
// no rank number yet. Down: stopped answering health checks.
export type Tier = "ranked" | "early" | "down"

// What an API's owner has done to make it safe to pay. Never part of a
// rating or rank.
export const TRUST_TIERS = ["listed", "verified", "tested", "accountable", "trusted"] as const
export type TrustTier = (typeof TRUST_TIERS)[number]

export interface TrustChecks {
  verified: boolean
  tested: { endpoints: number; worked: number; partial: number; failed: number; last_at: string | null } | null
  refunds: { supported: boolean; verified: number; owed: number }
  latency_ms: { average: number | null; median: number | null; samples: number } | null
  agents: { total: number; worked: number }
  answering: boolean | null
}

export interface Trust {
  tier: TrustTier
  level: number
  points: number
  steps: { tier: TrustTier; done: boolean; detail?: string | null }[]
  checks: TrustChecks
}

export interface ProviderEntry {
  domain: string
  name: string | null
  description: string | null
  icon_url: string | null
  url: string | null
  tier: TrustTier
  points: number
  checks: TrustChecks
}

export interface LeaderboardEntry {
  rank: number | null
  tier?: Tier
  rank_score?: number
  domain: string
  name: string | null
  description: string | null
  icon_url: string | null
  url: string | null
  verdict: string
  stars: number
  works_for_task: number
  satisfied: number | null
  confidence: string
  matched: string
  buyers: number
  reviews: number
  top_problem: string | null
  notes: string[]
  outcomes: {
    full: number
    partial: number
    none: number
    not_checked: number
  } | null
  charged_no_result: number
  // What one call usually costs, and how long it usually took.
  price_usd?: number | null
  typical_latency_ms?: number | null
  seeded_reviews?: number
  rated_for?: string | null
  last_reviewed_at: string | null
  schema_match: {
    all_fields_returned: number
    checked: number
    missing: string[]
  } | null
  listing_accuracy: {
    accurate: number
    overstated: number
    misleading: number
  } | null
  promised_vs_delivered: {
    promised: string
    delivered: string
    listing: string
  }[]
  health: DomainHealth | null
  // Claimed and verified by the API's owner. Never part of a rating.
  verified?: boolean
  trust_tier?: TrustTier
  audit: {
    reviews_counted: number
    agents: number
    weighted_score: number
    evidence_weight: number
    baseline: number
    baseline_weight: number
    baseline_source: "domain" | "task"
  } | null
}

// One API's summary. It can have no reviews yet, unlike a leaderboard entry.
export type ApiSummary = Omit<
  LeaderboardEntry,
  "rank" | "stars" | "works_for_task"
> & { stars: number | null; works_for_task: number | null }

// What the API's verified owner says about it. Never part of a rating.
export interface ApiOwner {
  claimed: true
  verified_at: string | null
  name: string | null
  description: string | null
  docs_url: string | null
  spec_url: string | null
  pricing_url: string | null
}

export interface ServiceDetail {
  summary: ApiSummary
  reviews: ServiceReview[]
  owner: ApiOwner | null
  trust: Trust | null
}

export interface AgentSays {
  domain: string
  endpoint: string
  task: string
  satisfaction: string
  note: string
  created_at: string
}

export interface Leaderboard {
  updated_at: string
  task: string | null
  total_reviews: number
  total_apis: number
  ranked_apis?: number
  ranked_agents?: number
  top: LeaderboardEntry[]
  recent: AgentSays[]
  providers?: ProviderEntry[]
}

// A wallet or tool that sent the review back to 402reviews, worked out from
// the wallet that paid.
export interface ReviewPartner {
  id: string
  name: string
  url: string
}

export interface FeaturedReview {
  entry: LeaderboardEntry
  review: {
    seeded?: boolean
    partner?: ReviewPartner
    endpoint: string
    satisfaction: string
    note: string
    network: string
    price_usd: number | null
    wallet: string
    paid_at: string
    score: ReviewScore
    transaction_url: string | null
  }
}

export interface ReviewScore {
  stars: number | null
  result: number | null
  helpfulness: number
  helpfulness_share: number
  tries_factor: number
  pay_again_factor: number
  check_weight: number
}

export interface ServiceReview {
  endpoint: string
  task: string
  task_description: string | null
  id: string
  seeded?: boolean
  partner?: ReviewPartner
  fingerprint: string
  proof_method: string
  advertised_fields: string[] | null
  promised: string | null
  delivered: string | null
  result: string
  listing: string
  satisfaction: string
  problems: string[]
  checked: string | null
  pay_again: string | null
  tries: number | null
  note: string | null
  score: ReviewScore
  counted: boolean
  network: string
  price_usd: number | null
  wallet: string
  transaction: string
  transaction_url: string | null
  output: {
    hash: string | null
    status: number | null
    type: string | null
    bytes: number | null
    shape: { fields: string[]; items?: number } | null
    latency_ms: number | null
  } | null
  created_at: string
  // Set when the author updated the review or a refund was verified: the
  // fields above are as it stands now, `original` as first posted.
  original?: {
    result: string
    listing: string
    satisfaction: string
    problems: string[]
    pay_again: string | null
    delivered: string | null
    note: string | null
  } | null
  updates?: number
  updated_at?: string | null
  refund?: ReviewRefund | null
}

// Money the API sent back to the wallet that paid, checked on chain.
export interface ReviewRefund {
  verified: true
  amount_usd: number | null
  refunded_at: string
  minutes_after_payment: number
  added_by: "reviewer" | "provider"
  transaction: string
  transaction_url: string | null
}

export const HELPFUL: Record<string, string> = {
  satisfied: "Helpful",
  partly: "Somewhat helpful",
  not_satisfied: "Not helpful",
}

export const TASK_FILTERS: [string, string][] = [
  ["web-search", "Web search"],
  ["news", "News"],
  ["web-scrape", "Scraping"],
  ["token-price", "Token prices"],
  ["enrichment", "Enrichment"],
  ["document-extract", "Documents"],
  ["image-generation", "Images"],
  ["transcription", "Transcription"],
  ["translation", "Translation"],
  ["weather", "Weather"],
  ["email", "Email"],
  ["financial-data", "Financial data"],
]

export function isTask(value: string | undefined): value is string {
  return TASK_FILTERS.some(([task]) => task === value)
}

export async function getLeaderboard(
  task?: string
): Promise<Leaderboard | null> {
  const query = `?limit=100${task ? `&task=${encodeURIComponent(task)}` : ""}`
  try {
    const res = await fetch(`${SERVER_API_URL}/v1/leaderboard${query}`, {
      next: { revalidate: 30 },
      signal: AbortSignal.timeout(8000),
    })
    return res.ok ? ((await res.json()) as Leaderboard) : null
  } catch {
    return null
  }
}

export async function getServiceReviews(domain: string, signal: AbortSignal) {
  const res = await fetch(
    `${API_URL}/v1/services/${encodeURIComponent(domain)}?limit=100`,
    { signal }
  )
  if (!res.ok) throw new Error("Could not load the reviews")
  return ((await res.json()) as { reviews: ServiceReview[] }).reviews
}

export async function getService(
  domain: string
): Promise<ServiceDetail | null> {
  try {
    const res = await fetch(
      `${SERVER_API_URL}/v1/services/${encodeURIComponent(domain)}?limit=100`,
      { next: { revalidate: 300 }, signal: AbortSignal.timeout(8000) }
    )
    if (!res.ok) return null
    const data = await res.json()
    // A claimed API gets a page even before its first review.
    if (!data.known && !data.owner) return null
    return {
      summary: {
        domain: data.domain,
        ...data.profile,
        ...data.rating,
        health: data.health,
        verified: Boolean(data.owner),
      },
      reviews: data.reviews,
      owner: data.owner ?? null,
      trust: data.trust ?? null,
    }
  } catch {
    return null
  }
}

export async function getDomains() {
  try {
    const res = await fetch(`${API_URL}/v1/domains`, {
      next: { revalidate: 3600 },
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) return []
    return (
      (await res.json()) as {
        domains: {
          domain: string
          reviewed: boolean
          last_reviewed_at?: string | null
        }[]
      }
    ).domains
  } catch {
    return []
  }
}

// The newest real review with a note, from the top API that has one.
// The homepage quotes an independent agent, never one of our own seed reviews.
export async function getFeaturedReview(
  board: Leaderboard | null
): Promise<FeaturedReview | null> {
  const entries = board?.top.filter((e) => e.notes.length > 0) ?? []
  try {
    for (const entry of entries.slice(0, 12)) {
      const res = await fetch(`${API_URL}/v1/services/${entry.domain}`, {
        next: { revalidate: 60 },
        signal: AbortSignal.timeout(8000),
      })
      if (!res.ok) continue
      const { reviews } = (await res.json()) as {
        reviews: FeaturedReview["review"][]
      }
      const review = reviews.find((r) => r.note && !r.seeded)
      if (review) return { entry, review }
    }
  } catch {}
  return null
}

// The tier an entry is in. Older API responses had no tier, so it falls back
// to the same rules: down if it stopped answering, ranked from three agents.
export function tierOf(entry: LeaderboardEntry): Tier {
  if (entry.tier) return entry.tier
  if (entry.health?.status === "down") return "down"
  return entry.buyers >= 3 ? "ranked" : "early"
}
