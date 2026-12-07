import {
  BASE,
  type FindPayments,
  type FoundPayment,
  USDC_BASE,
} from "./chains.ts"
import { DEFAULT_WELCOME_SEEDS } from "./credits.ts"
import type { ApiReview, SeedingRequest, SeedingResult } from "./store.ts"

// Paid seeding. A verified provider picks endpoints, pays a quote in USDC on
// Base, and 402reviews' seeding agent pays for real calls to each one and
// reviews what came back. The provider pays for the run, never for a result:
// every review is published, good or bad, labelled "seeded by 402reviews".

// The provider covers the call fees, so pricier endpoints can be seeded too.
export const SEED_MAX_PRICE_USD = 1
export const SEED_MAX_ENDPOINTS = 10
// Room for a line per endpoint on what to try it on.
export const SEED_NOTES_MAX = 2000
// The agent may call each endpoint up to this many times, and the quote
// covers all of them.
export const SEED_CALLS_PER_ENDPOINT = 3
export const DEFAULT_RUN_FEE_USD = 3

// A request in one of these blocks a new one for the same API.
export const ACTIVE_SEEDING = ["open", "awaiting_payment", "queued", "running"]

// What runs each paid job. Reports name it, so a provider knows which agent
// their API was tried by.
export const SEEDING_HARNESS = "Claude Managed Agents"
export const SEEDING_MODEL = "claude-opus-5-5"
const RAN = ["running", "done", "failed"]

export const RUN_NOT_RESULT =
  "You're paying for the run. We publish whatever we find, good or bad. Results aren't guaranteed."

export interface SeedingConfig {
  // Where providers send USDC on Base. Paid seeding is off without it.
  payTo: string | null
  runFeeUsd: number
  // Free endpoint seeds a newly verified merchant gets. None when unset.
  welcomeSeeds?: number
}

export function seedingConfig(
  env: Record<string, string | undefined> = process.env
): SeedingConfig {
  const payTo = env.SEED_PAY_TO?.trim() ?? ""
  const fee = Number(env.SEED_RUN_FEE_USD)
  const welcome = Number(env.SEED_WELCOME_CREDITS ?? DEFAULT_WELCOME_SEEDS)
  return {
    payTo: /^0x[0-9a-fA-F]{40}$/.test(payTo) ? payTo : null,
    runFeeUsd: Number.isFinite(fee) && fee > 0 ? fee : DEFAULT_RUN_FEE_USD,
    welcomeSeeds: Number.isInteger(welcome) && welcome > 0 ? welcome : 0,
  }
}

// The run fee for each endpoint plus every call the agent may make, rounded
// up to the cent.
export function quoteUsd(
  endpoints: { priceUsd: number }[],
  runFeeUsd: number
): number {
  const total = endpoints.reduce(
    (sum, endpoint) =>
      sum + runFeeUsd + SEED_CALLS_PER_ENDPOINT * endpoint.priceUsd,
    0
  )
  return Math.ceil(Math.round(total * 1e6) / 1e4) / 100
}

// USDC has 6 decimals.
export const usdcAtomic = (usd: number) => BigInt(Math.round(usd * 1e6))

export function seedingTarget(payTo: string) {
  return { network: BASE, asset: USDC_BASE, payTo }
}

const iso = (date: Date | null | undefined) =>
  date ? date.toISOString() : null

// Ways to pay beside a plain transfer: the x402 link agents pay with their
// own wallet, and whether the Daimo checkout is on.
export type PayLinks = { apiUrl?: string; daimo?: boolean }

export const x402PayUrl = (apiUrl: string, id: string) =>
  `${apiUrl}/v1/merchant/seeding/${encodeURIComponent(id)}/x402`

// What a seeded review found, for the run's report. Notes held for
// moderation stay out.
function reviewReport(review: ApiReview) {
  const returned = review.outputShape?.fields ?? null
  const advertised = review.advertisedFields ?? null
  return {
    id: review.id,
    task: review.task,
    result: review.result,
    listing: review.listing,
    satisfaction: review.satisfaction,
    problems: review.problems,
    promised: review.promised,
    delivered: review.delivered,
    note: review.noteStatus === "clean" ? review.note : null,
    price_usd: review.priceUsd,
    latency_ms: review.latencyMs,
    output_status: review.outputStatus,
    output_type: review.outputType,
    output_bytes: review.outputBytes,
    fields_returned: returned,
    fields_missing:
      returned && advertised
        ? advertised.filter((field) => !returned.includes(field))
        : null,
    created_at: review.createdAt.toISOString(),
  }
}

export function seedingView(
  request: SeedingRequest,
  results: SeedingResult[] = [],
  links: PayLinks = {},
  reviews: Map<string, ApiReview> = new Map()
) {
  const unpaid =
    request.status === "awaiting_payment" &&
    request.payTo !== null &&
    request.priceUsd !== null
  return {
    id: request.id,
    domain: request.domain,
    email: request.email,
    endpoints: request.endpoints.map((e) => ({
      url: e.url,
      price_usd: e.priceUsd,
      free: Boolean(e.free),
    })),
    // Endpoints free endpoint seeds paid for, the run fee and calls included.
    free_endpoints: request.endpoints.filter((e) => e.free).length,
    notes: request.notes,
    status: request.status,
    price_usd: request.priceUsd ?? null,
    ...(unpaid && {
      payment: {
        network: "Base",
        chain: BASE,
        asset: "USDC",
        asset_address: USDC_BASE,
        pay_to: request.payTo,
        amount_usd: request.priceUsd,
        ...(links.apiUrl && { x402_url: x402PayUrl(links.apiUrl, request.id) }),
        daimo: Boolean(links.daimo),
        how: links.apiUrl
          ? `An agent pays x402_url with its own x402 wallet (USDC on Base, ${(request.priceUsd as number).toFixed(2)} exactly), and the run starts at once. Or send ${(request.priceUsd as number).toFixed(2)} USDC on Base to ${request.payTo}, then confirm with the wallet you paid from.`
          : `Send ${(request.priceUsd as number).toFixed(2)} USDC on Base to ${request.payTo}, then confirm with the wallet you paid from.`,
        terms: RUN_NOT_RESULT,
      },
    }),
    paid_at: iso(request.paidAt),
    payment_transaction: request.paymentTransaction ?? null,
    started_at: iso(request.startedAt),
    finished_at: iso(request.finishedAt),
    agent: RAN.includes(request.status)
      ? { harness: SEEDING_HARNESS, model: SEEDING_MODEL }
      : null,
    results: results
      .filter((result) => result.requestId === request.id)
      .map((result) => {
        const review = result.reviewId ? reviews.get(result.reviewId) : undefined
        return {
          url: result.url,
          outcome: result.outcome,
          review_id: result.reviewId,
          detail: result.detail,
          review: review ? reviewReport(review) : null,
        }
      }),
    created_at: iso(request.createdAt),
    updated_at: iso(request.updatedAt),
  }
}

// The payments from `wallet` that cover the quote, newest first. Only
// payments made after the quote count.
export async function coveringPayments(
  findPayments: FindPayments,
  request: SeedingRequest,
  wallet: string,
  transaction?: string
): Promise<FoundPayment[]> {
  if (!request.payTo || request.priceUsd === null) return []
  const found = await findPayments({
    wallet,
    target: seedingTarget(request.payTo),
    transaction,
    since: request.createdAt,
  })
  const due = usdcAtomic(request.priceUsd)
  return found
    .filter((payment) => payment.amount >= due)
    .sort((a, b) => b.paidAt.getTime() - a.paidAt.getTime())
}
