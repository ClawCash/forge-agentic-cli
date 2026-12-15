import type { Trust } from "@/lib/leaderboard"
import { SERVER_API_URL } from "@/lib/links"

// The merchants page calls /v1/merchant/* with the session token kept in an
// httpOnly cookie, so the token never reaches the page's scripts.

export const MERCHANT_COOKIE = "merchant_session"
// An invite code from a link, kept through sign-in.
export const INVITE_COOKIE = "merchant_invite"
export const INVITE_CODE = /^[A-HJ-NP-Z2-9]{8}$/
export const inviteUrl = (code: string) => `https://providers.402reviews.xyz/?invite=${code}`
// Holds Google sign-in's state and PKCE verifier for a few minutes.
export const GOOGLE_COOKIE = "merchant_google"
// The provider app lives at the root of providers.402reviews.xyz (and, before
// that, app.402reviews.xyz, which now redirects there).
export const onProviderHost = (host: string | null) => /^(providers|app)\./.test(host ?? "")
// Where to return after Google sign-in. Only an app's approval page.
export const GOOGLE_NEXT_COOKIE = "merchant_google_next"
export const safeNext = (path: string) =>
  path.startsWith("/merchants/authorize?") && !path.includes("\\") && path.length < 4000
const BASE = SERVER_API_URL

export interface SeedingRequest {
  id: string
  domain: string
  // `free` marks an endpoint a free endpoint seed paid for.
  endpoints: { url: string; price_usd: number; free?: boolean }[]
  free_endpoints?: number
  notes: string | null
  // Paid runs: awaiting_payment, queued, running, then done or failed.
  // Requests from before paid seeding: open, then seeded or declined.
  status:
    | "awaiting_payment"
    | "queued"
    | "running"
    | "done"
    | "failed"
    | "open"
    | "seeded"
    | "declined"
  price_usd: number | null
  // Present while a quote waits to be paid.
  payment?: {
    network: string
    chain?: string
    asset: string
    asset_address?: string
    x402_url?: string
    daimo?: boolean
    pay_to: string
    amount_usd: number
    how: string
    terms: string
  }
  paid_at: string | null
  payment_transaction: string | null
  started_at: string | null
  finished_at: string | null
  // The agent that ran it, once it has started.
  agent?: { harness: string; model: string } | null
  results: {
    url: string
    outcome: "reviewed" | "failed" | "not_run"
    review_id: string | null
    detail: string | null
    // What the published review found.
    review?: SeedReview | null
  }[]
  created_at: string
  updated_at: string
}

// One seeded review, as a run's report shows it.
export interface SeedReview {
  id: string
  task: string
  result: string
  listing: string
  satisfaction: string
  problems: string[]
  promised: string | null
  delivered: string | null
  note: string | null
  price_usd: number | null
  latency_ms: number | null
  output_status: number | null
  output_type: string | null
  output_bytes: number | null
  fields_returned: string[] | null
  fields_missing: string[] | null
  created_at: string
}

// A paid endpoint found in the API's openapi.json or /.well-known/x402.
export interface FoundEndpoint {
  url: string
  path: string
  methods: string[]
  summary: string | null
  price_usd: number | null
  price_source: "listed" | "live" | null
  protocols: string[]
  problem: string | null
}

export interface EndpointScan {
  domain: string
  sources: string[]
  skipped_templated: number
  max_price_usd: number
  max_endpoints: number
  run_fee_usd: number | null
  calls_per_endpoint: number
  seeding_open: boolean
  // Free endpoint seeds this merchant can use on the run being set up.
  free_seeds?: number
  endpoints: FoundEndpoint[]
}

export interface MerchantProfile {
  name: string | null
  description: string | null
  docs_url: string | null
  spec_url: string | null
  pricing_url: string | null
  contact_email: string | null
}

export interface Claim {
  domain: string
  status: "pending" | "verified"
  method: "dns" | "file" | null
  created_at: string
  checked_at: string | null
  verified_at: string | null
  last_error: string | null
  verification?: {
    code: string
    dns: { type: string; name: string; value: string }
    file: { url: string; contents: string }
  }
  profile?: MerchantProfile | null
  // What the API's own site says about it: name, a line about it and its icon.
  listing?: { name: string | null; description: string | null; icon_url: string | null }
  seeding_requests?: SeedingRequest[]
  payment_failures?: { endpoint: string; error: string; created_at: string }[]
  // The API's trust tier and the steps up; older APIs may not send it.
  trust?: Trust
}

// A key for the providers MCP, as the dashboard lists it. Never the key.
export interface ProviderKeyView {
  id: string
  prefix: string
  // The app that made it by signing in, or null for a key made by hand.
  name: string | null
  created_at: string
  last_used_at: string | null
}

// Someone this merchant invited: how far they got, never their email.
export interface InviteView {
  status: "pending" | "rewarded"
  domain: string | null
  created_at: string
  rewarded_at: string | null
}

export interface MerchantMe {
  email: string
  claims: Claim[]
  provider_keys?: ProviderKeyView[]
  tour_done?: boolean
  // Free endpoint seeds left. Each covers an endpoint's run fee and calls.
  free_seeds?: number
  invite?: {
    code: string
    seeds_each: number
    max_rewarded: number
    invites: InviteView[]
  }
  invited?: { status: "pending" | "rewarded" } | null
  limits: {
    seed_max_price_usd: number
    seed_max_endpoints: number
    seed_run_fee_usd: number | null
    seed_calls_per_endpoint: number
    seeding_open: boolean
  }
}

export async function merchantApi(
  path: string,
  {
    method = "POST",
    body,
    token,
  }: { method?: string; body?: unknown; token?: string } = {}
) {
  const res = await fetch(`${BASE}/v1/merchant/${path}`, {
    method,
    headers: {
      ...(body !== undefined && { "Content-Type": "application/json" }),
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null)
  if (!res) {
    return {
      status: 502,
      data: { error: "The API didn't answer. Try again." } as Record<
        string,
        unknown
      >,
    }
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
  return { status: res.status, data }
}

export type MeResult =
  | { state: "ok"; me: MerchantMe }
  | { state: "signed-out" }
  | { state: "error"; message: string }

export async function loadMe(token: string | undefined): Promise<MeResult> {
  if (!token) return { state: "signed-out" }
  const { status, data } = await merchantApi("me", { method: "GET", token })
  if (status === 401) return { state: "signed-out" }
  if (status !== 200) {
    return {
      state: "error",
      message: String(data.error ?? `The API answered ${status}`),
    }
  }
  return { state: "ok", me: data as unknown as MerchantMe }
}

// Whether "Continue with Google" is set up on the API.
export async function googleEnabled() {
  const { status, data } = await merchantApi("config", { method: "GET" })
  return status === 200 && typeof data.google_client_id === "string"
}

// What the public API page knows about a domain: its rating, endpoints and
// every review, read straight from GET /v1/services/:domain.
export interface ApiReview {
  id: string
  task: string
  endpoint: string
  result: "full" | "partial" | "none" | "not_checked"
  listing: string | null
  problems: string[]
  note: string | null
  promised: string | null
  delivered: string | null
  created_at: string
  seeded?: boolean
  partner?: { id: string; name: string; url: string }
  price_usd: number | null
  transaction_url: string | null
  tries: number | null
  // Set once the author updated it, or a refund was verified on chain.
  updates?: number
  updated_at?: string | null
  refund?: {
    amount_usd: number | null
    minutes_after_payment: number
    added_by: "reviewer" | "provider"
    transaction_url: string | null
  } | null
}

export interface ApiRating {
  stars: number | null
  works_for_task: number | null
  typical_latency_ms: number | null
  typical_tries: number | null
  reviews: number
  buyers: number
}

export interface ApiData {
  rating: ApiRating
  endpoints: (ApiRating & {
    endpoint: string
    health: { status: string; checked_at: string } | null
  })[]
  reviews: ApiReview[]
}

export async function loadApi(domain: string): Promise<ApiData | null> {
  const res = await fetch(
    `${BASE}/v1/services/${encodeURIComponent(domain)}?limit=100`,
    { cache: "no-store", signal: AbortSignal.timeout(10_000) }
  ).catch(() => null)
  if (!res?.ok) return null
  return (await res.json().catch(() => null)) as ApiData | null
}

// An API's latest weekly head to head, from GET /v1/merchant/claims/:domain/head-to-heads.
export type HeadToHeadEndpoint = { url: string; domain: string; path: string; name: string | null; mine: boolean }
export type HeadToHeadData =
  | { week: null; weeks_shown: number }
  | {
      week: string
      weeks_shown: number
      task: string
      category: string
      model: string | null
      tries: number
      picks: number
      last_week: { tries: number; picks: number; beatBy: string[] } | null
      others: number
      in_play: string[]
      speed: { ms: number; faster_than: number; compared: number } | null
      head_to_head: {
        rival: { domain: string; name: string | null }
        side: "won" | "lost"
        count: number
        reason: string
      }[]
      fixes: { title: string; detail: string; lost: number; code?: string; path?: string }[]
      asks: {
        id: string
        ask: string
        pick: HeadToHeadEndpoint | null
        runner_up: HeadToHeadEndpoint | null
        reason: string
        passed_over_you: { path: string; code: string; why: string } | null
      }[]
      history: { week: string; tries: number; picks: number }[]
    }

export async function loadHeadToHeads(domain: string, token: string | undefined): Promise<HeadToHeadData | null> {
  if (!token) return null
  const { status, data } = await merchantApi(`claims/${encodeURIComponent(domain)}/head-to-heads`, { method: "GET", token })
  return status === 200 ? (data as unknown as HeadToHeadData) : null
}
