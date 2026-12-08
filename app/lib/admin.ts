import { SERVER_API_URL } from "@/lib/links"

// The admin dashboard reads GET /v1/admin/stats with the session token kept in
// an httpOnly cookie, so the token never reaches the page's scripts.

export const ADMIN_COOKIE = "admin_session"
export const ADMIN_API_URL = process.env.ADMIN_API_URL ?? SERVER_API_URL

export interface AdminStats {
  generated_at: string
  // Who is signed in to the dashboard.
  admin_email?: string
  active: { dau: number; wau: number; mau: number; tau: number }
  totals: {
    users: number
    users_last_7_days: number
    auto_review_on: number
    reviews: number
    reviews_seeded: number
    reviews_last_7_days: number
    reviews_without_account: number
    failure_reports: number
    requests_last_30_days: number
    anonymous_requests_last_30_days: number
  }
  daily: {
    day: string
    active: number
    signups: number
    reviews: number
    requests: number
  }[]
  people: {
    email: string
    signed_up_at: string
    last_active_at: string
    reviews: number
    seeded_reviews: number
    failure_reports: number
    requests: number
    auto_review: boolean
  }[]
  activity: {
    at: string
    type: "signup" | "review" | "failure_report"
    who: string | null
    title: string
    detail: string | null
    seeded: boolean
  }[]
  requests_by_kind: { kind: string; signed_in: number; anonymous: number }[]
  clients: { client: string; requests: number }[]
  merchants?: {
    // What merchants did; older dashboards may not send these yet.
    totals?: {
      merchants: number
      merchants_last_7_days: number
      claims: number
      verified: number
      pending: number
      connected_apps: number
      keys: number
      seeding_open: number
      verified_merchants?: number
      verified_merchants_last_7_days?: number
      tested_merchants?: number
      paying_merchants?: number
      test_runs?: number
      free_runs?: number
      invites_accepted?: number
      invites_rewarded?: number
      free_seeds_granted?: number
      free_seeds_used?: number
    }
    funnel?: { step: "signed_up" | "claimed" | "verified" | "tested" | "paid"; merchants: number }[]
    daily?: {
      day: string
      signups: number
      verifications?: number
      verified_total?: number
      runs?: number
    }[]
    accounts?: {
      email: string
      first_seen_at: string
      last_active_at: string
      sign_in: string | null
      apis: { domain: string; status: "pending" | "verified" }[]
      apps: string[]
      keys: number
      seeding_requests: number
      actions: number
    }[]
    events?: {
      at: string
      email: string
      kind: string
      domain: string | null
      detail: string | null
    }[]
    claims: {
      domain: string
      email: string
      status: "pending" | "verified"
      method: string | null
      created_at: string
      verified_at: string | null
      reviews?: number
      seeded_reviews?: number
      seeding?: string | null
    }[]
    seeding_requests: {
      id: string
      domain: string
      email: string
      endpoints: { url: string; price_usd: number }[]
      notes: string | null
      status:
        | "awaiting_payment"
        | "queued"
        | "running"
        | "done"
        | "failed"
        | "open"
        | "seeded"
        | "declined"
      price_usd?: number | null
      paid_at?: string | null
      payment_transaction?: string | null
      results?: { url: string; outcome: string; review_id: string | null; detail: string | null }[]
      error?: string | null
      created_at: string
    }[]
  }
  // What merchants paid for test runs; older APIs may not send it yet.
  revenue?: Revenue
}

export interface Revenue {
  totals: {
    all_time_usd: number
    last_30_days_usd: number
    last_7_days_usd: number
    paid_runs: number
    paying_merchants: number
    average_run_usd: number
    internal_usd: number
    call_spend_usd: number
    agent_cost_usd: number
    net_usd: number
  }
  daily: { day: string; usd: number; total_usd: number }[]
  payments: {
    id: string
    domain: string
    email: string
    amount_usd: number
    paid_at: string
    transaction: string | null
    pay_to: string | null
    endpoints: number
    status: string
    call_spend_usd: number
    agent_cost_usd: number | null
    internal: boolean
  }[]
}

export type StatsResult =
  | { state: "ok"; stats: AdminStats }
  | { state: "signed-out" }
  | { state: "error"; message: string }

export async function loadStats(
  token: string | undefined
): Promise<StatsResult> {
  if (!token) return { state: "signed-out" }
  const res = await fetch(`${ADMIN_API_URL}/v1/admin/stats`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null)
  if (res?.status === 401) return { state: "signed-out" }
  if (!res?.ok) {
    return {
      state: "error",
      message: res ? `The API answered ${res.status}` : "The API didn't answer",
    }
  }
  return { state: "ok", stats: (await res.json()) as AdminStats }
}

// Passes a sign-in step to the API and returns its answer as is.
export async function forward(path: string, body: unknown) {
  const res = await fetch(`${ADMIN_API_URL}/v1/admin/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null)
  if (!res) {
    return { status: 502, data: { error: "The API didn't answer. Try again." } }
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
  return { status: res.status, data }
}
