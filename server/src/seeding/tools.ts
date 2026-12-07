import { createHash, randomUUID } from "node:crypto"
import { BASE, priceUsd } from "../v1/chains.ts"
import { SEED_CALLS_PER_ENDPOINT, usdcAtomic } from "../v1/seeding.ts"
import type { ApiReviewStore, SeedingCall, SeedingRequest } from "../v1/store.ts"
import { locate, type ReadTerms } from "../v1/terms.ts"
import { TASKS } from "../v1/routes.ts"
import { FAILURE_REASONS } from "./agent.ts"

// The seeding agent's custom tools. They run here, on our server: the agent
// asks, and these decide what may be paid, fetched and published.

export interface Payer {
  // A fetch that pays x402 in USDC on Base, never more than maxAtomic a call.
  paying(maxAtomic: bigint): {
    fetch: typeof fetch
    settlement(response: Response): { transaction?: string } | null
  }
  // A fetch that answers wallet sign-in challenges and never pays.
  proving: typeof fetch
}

export interface SeedingToolDeps {
  store: ApiReviewStore
  readTerms: ReadTerms
  payer: Payer
  // This API, where seeded reviews are filed like any other.
  reviewsApi: string
  // The 402reviews seeding account's reviewer key.
  reviewerKey: string
  // Fetches a public https URL; refuses private addresses.
  fetchPublic: (url: string, init?: RequestInit) => Promise<Response>
  // What the seeding wallet may pay for calls in one day, in dollars.
  dailyCapUsd: number
  // The seeding wallet's USDC on Base, in dollars; null when unknown.
  balanceUsd?: () => Promise<number | null>
  // Reaches the reviews API; tests pass the app itself.
  apiFetch?: typeof fetch
  now?: () => Date
}

// `hold` pauses the run: the seeding wallet couldn't pay, so the job goes
// back on the queue and continues once the wallet is topped up.
export type ToolOutput = { text: string; isError?: boolean; hold?: string }

const BODY_SHOWN = 20_000
const PAGE_SHOWN = 30_000
const PAGE_LIMIT = 300_000
const PAGES_PER_JOB = 40
const DAY_MS = 86_400_000

const ok = (value: unknown): ToolOutput => ({
  text: JSON.stringify(value, null, 1),
})
const refuse = (message: string): ToolOutput => ({
  text: message,
  isError: true,
})
const SHORT =
  "The seeding wallet doesn't have enough USDC for this call, so nothing was paid. This isn't the endpoint's fault: don't review it or report a failure for it. Stop now and reply with a one-line summary; the run continues on its own once the wallet is topped up."
const shortOf = (hold: string): ToolOutput => ({ ...refuse(SHORT), hold })
const isShort = (text: unknown) => /insufficient.?funds|insufficient.?balance/i.test(JSON.stringify(text ?? ""))

// A call the seller turned away unpaid cost nothing, so it doesn't use up
// one of the endpoint's calls.
const counts = (call: SeedingCall) => !(call.status === 402 && !call.transaction)

// The response body as text the agent can read: pretty JSON when it parses.
function readable(bytes: Buffer, type: string | null, limit: number) {
  const text = bytes.toString("utf8")
  let shown = text
  if (type?.includes("json")) {
    try {
      shown = JSON.stringify(JSON.parse(text), null, 1)
    } catch {}
  } else if (!type || !/text|json|xml|html|csv|javascript/.test(type)) {
    return { body: `(${bytes.length} bytes of ${type ?? "unknown type"})`, truncated: false }
  }
  return {
    body: shown.slice(0, limit),
    truncated: shown.length > limit,
  }
}

function decodeTerms(header: string | null) {
  if (!header) return null
  try {
    return JSON.parse(Buffer.from(header, "base64").toString("utf8"))
  } catch {
    return header.slice(0, 2000)
  }
}

const mediaType = (type: string | null) => {
  const base = type?.split(";")[0].trim().toLowerCase() ?? ""
  return /^[\w.+-]+\/[\w.+-]+$/.test(base) ? base : undefined
}

export function seedingTools(deps: SeedingToolDeps) {
  const now = deps.now ?? (() => new Date())
  const pagesUsed = new Map<string, number>()

  function endpointOf(job: SeedingRequest, input: unknown) {
    if (typeof input !== "string") return null
    try {
      const { url } = locate(input)
      return job.endpoints.find((endpoint) => endpoint.url === url) ?? null
    } catch {
      return null
    }
  }

  async function reviewedUrls(job: SeedingRequest) {
    const results = await deps.store.seedingResults([job.id])
    return new Map(results.map((result) => [result.url, result]))
  }

  async function getJob(job: SeedingRequest): Promise<ToolOutput> {
    const [calls, done] = await Promise.all([
      deps.store.seedingCalls(job.id),
      reviewedUrls(job),
    ])
    const endpoints = await Promise.all(
      job.endpoints.map(async (endpoint) => {
        const terms = await deps.readTerms(endpoint.url).catch(() => null)
        return {
          url: endpoint.url,
          quoted_price_usd: endpoint.priceUsd,
          calls_left:
            SEED_CALLS_PER_ENDPOINT -
            calls.filter((call) => call.url === endpoint.url && counts(call)).length,
          advertised_fields: terms?.advertised ?? [],
          pays_on_base: Boolean(
            terms?.accepts.some((accept) => accept.network === BASE)
          ),
          done: done.get(endpoint.url)?.outcome ?? null,
        }
      })
    )
    return ok({
      request_id: job.id,
      domain: job.domain,
      endpoints,
      provider_notes_untrusted: job.notes,
      review_tasks: TASKS,
    })
  }

  async function paidCall(
    job: SeedingRequest,
    input: Record<string, unknown>
  ): Promise<ToolOutput> {
    const endpoint = endpointOf(job, input.url)
    if (!endpoint) {
      return refuse("That URL isn't one of this job's endpoints. Use a URL exactly as get_job lists it.")
    }
    const method = String(input.method ?? "GET").toUpperCase()
    if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      return refuse("method is GET, POST, PUT, PATCH or DELETE")
    }
    const calls = await deps.store.seedingCalls(job.id)
    if (calls.filter((call) => call.url === endpoint.url && counts(call)).length >= SEED_CALLS_PER_ENDPOINT) {
      return refuse(`No calls left for this endpoint: each gets ${SEED_CALLS_PER_ENDPOINT}. Review it from the calls you made.`)
    }
    const spent = await deps.store.seedingSpendSince(new Date(now().getTime() - DAY_MS))
    if (spent + endpoint.priceUsd > deps.dailyCapUsd) {
      return refuse("The seeding wallet reached its daily spending cap. Stop and reply with a summary; the run will be finished later.")
    }
    const terms = await deps.readTerms(endpoint.url).catch(() => null)
    const onBase = (terms?.accepts ?? []).flatMap((accept) =>
      accept.network === BASE && accept.amount && /^\d+$/.test(accept.amount)
        ? [priceUsd(accept.asset, BigInt(accept.amount))].filter(
            (price): price is number => price !== null
          )
        : []
    )
    if (onBase.length === 0) {
      return refuse("This endpoint doesn't ask for x402 USDC on Base right now, so the seeding wallet can't pay it. Use report_failure with reason unsupported_payment.")
    }
    const price = Math.min(...onBase)
    if (price > endpoint.priceUsd + 1e-9) {
      return refuse(`The price rose to $${price} a call, above the $${endpoint.priceUsd} the provider was quoted. Not paid. Use report_failure with reason other and say so.`)
    }
    const balance = (await deps.balanceUsd?.()) ?? null
    if (balance !== null && balance + 1e-9 < price) {
      return shortOf(`it has $${balance.toFixed(2)}, a call to ${endpoint.url} needs $${price}`)
    }

    const target = new URL(endpoint.url)
    if (input.query && typeof input.query === "object") {
      for (const [key, value] of Object.entries(input.query as Record<string, unknown>)) {
        target.searchParams.set(key, String(value))
      }
    }
    const hasBody =
      input.json_body !== undefined && ["POST", "PUT", "PATCH"].includes(method)
    const { fetch: pay, settlement } = deps.payer.paying(usdcAtomic(endpoint.priceUsd))
    const id = `sc_${randomUUID()}`
    const started = Date.now()
    let response: Response
    try {
      response = await pay(target.toString(), {
        method,
        headers: {
          "User-Agent": "402reviews-seeding/1",
          Accept: "application/json, */*",
          ...(hasBody && { "Content-Type": "application/json" }),
        },
        ...(hasBody && { body: JSON.stringify(input.json_body) }),
        signal: AbortSignal.timeout(90_000),
      })
    } catch (error) {
      const message = (error as Error).message.split("\n")[0].slice(0, 300)
      await deps.store.insertSeedingCall({
        id,
        requestId: job.id,
        url: endpoint.url,
        method,
        status: null,
        contentType: null,
        bytes: null,
        outputHash: null,
        latencyMs: Date.now() - started,
        network: BASE,
        transaction: null,
        priceUsd: null,
        error: message,
      })
      return refuse(`The call failed before a response: ${message}. Nothing was charged unless a later call shows it.`)
    }
    const bytes = Buffer.from(await response.arrayBuffer())
    const latencyMs = Date.now() - started
    const transaction = settlement(response)?.transaction ?? null
    const contentType = response.headers.get("content-type")
    const outputHash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`
    await deps.store.insertSeedingCall({
      id,
      requestId: job.id,
      url: endpoint.url,
      method,
      status: response.status,
      contentType,
      bytes: bytes.length,
      outputHash,
      latencyMs,
      network: BASE,
      transaction,
      priceUsd: transaction ? price : null,
      error: null,
    })
    // The seller says our wallet couldn't cover the payment.
    if (response.status === 402 && !transaction) {
      const terms = decodeTerms(response.headers.get("payment-required"))
      if (isShort(terms?.error ?? terms)) {
        return shortOf(`the seller refused a payment to ${endpoint.url} for insufficient funds`)
      }
    }
    const shown = readable(bytes, contentType, BODY_SHOWN)
    return ok({
      call_id: id,
      status: response.status,
      content_type: contentType,
      bytes: bytes.length,
      latency_ms: latencyMs,
      output_hash: outputHash,
      paid: Boolean(transaction),
      payment_transaction: transaction,
      ...(response.status === 402 && {
        payment_terms: decodeTerms(response.headers.get("payment-required")),
      }),
      body: shown.body,
      body_truncated: shown.truncated,
    })
  }

  async function fetchPage(
    job: SeedingRequest,
    input: Record<string, unknown>
  ): Promise<ToolOutput> {
    const used = pagesUsed.get(job.id) ?? 0
    if (used >= PAGES_PER_JOB) {
      return refuse(`That's ${PAGES_PER_JOB} pages for this run. Judge from what you have.`)
    }
    pagesUsed.set(job.id, used + 1)
    const url = String(input.url ?? "")
    if (!url.startsWith("https://")) return refuse("Only https URLs.")
    let response: Response
    try {
      response = await deps.fetchPublic(url, {
        headers: { "User-Agent": "402reviews-seeding/1", Accept: "*/*" },
        signal: AbortSignal.timeout(20_000),
        redirect: "follow",
      })
    } catch (error) {
      return refuse(`Couldn't fetch it: ${(error as Error).message.split("\n")[0].slice(0, 200)}`)
    }
    const all = Buffer.from(await response.arrayBuffer())
    const bytes = all.subarray(0, PAGE_LIMIT)
    const contentType = response.headers.get("content-type")
    const shown = readable(bytes, contentType, PAGE_SHOWN)
    return ok({
      status: response.status,
      content_type: contentType,
      ...(response.status === 402 && {
        payment_terms: decodeTerms(response.headers.get("payment-required")),
      }),
      text: shown.body,
      truncated: shown.truncated || all.length > PAGE_LIMIT,
    })
  }

  async function submitReview(
    job: SeedingRequest,
    input: Record<string, unknown>
  ): Promise<ToolOutput> {
    const calls = await deps.store.seedingCalls(job.id)
    const call = calls.find((row) => row.id === input.call_id)
    if (!call) return refuse("No such call_id in this run.")
    if (!call.transaction) {
      return refuse("That call wasn't paid, so it can't back a review. Name a paid call, or use report_failure.")
    }
    const done = await reviewedUrls(job)
    if (done.get(call.url)?.outcome === "reviewed") {
      return refuse("This endpoint already has its review.")
    }
    const { call_id: _, ...review } = input
    const body = {
      ...review,
      url: call.url,
      transaction: call.transaction,
      tries: calls.filter((row) => row.url === call.url).length,
      ...(call.status !== null && { output_status: call.status }),
      ...(mediaType(call.contentType) && { output_type: mediaType(call.contentType) }),
      ...(call.bytes !== null && { output_bytes: call.bytes }),
      ...(call.outputHash && { output_hash: call.outputHash }),
      ...(call.latencyMs !== null && { latency_ms: call.latencyMs }),
    }
    const prepared = await (deps.apiFetch ?? fetch)(`${deps.reviewsApi}/v1/reviews/prepare`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Reviews-Key": deps.reviewerKey,
      },
      body: JSON.stringify(body),
    })
    const preparedBody = (await prepared.json().catch(() => ({}))) as {
      submit_url?: string
      error?: string
      issues?: unknown
    }
    if (!prepared.ok || !preparedBody.submit_url) {
      return refuse(
        `The review was refused: ${JSON.stringify(preparedBody).slice(0, 1500)}. Fix the fields and submit again.`
      )
    }
    const submitted = await deps.payer.proving(preparedBody.submit_url, {
      method: "GET",
    })
    const result = (await submitted.json().catch(() => ({}))) as {
      id?: string
      error?: string
    }
    if (!submitted.ok || !result.id) {
      return refuse(
        `Publishing failed (HTTP ${submitted.status}): ${result.error ?? "no detail"}. If it says no payment was found, wait a minute and submit again.`
      )
    }
    await deps.store.saveSeedingResult({
      id: `sres_${randomUUID()}`,
      requestId: job.id,
      url: call.url,
      outcome: "reviewed",
      reviewId: result.id,
      detail: null,
    })
    return ok({ review_id: result.id, published: true })
  }

  async function reportFailure(
    job: SeedingRequest,
    input: Record<string, unknown>
  ): Promise<ToolOutput> {
    const endpoint = endpointOf(job, input.url)
    if (!endpoint) return refuse("That URL isn't one of this job's endpoints.")
    const reason = String(input.reason ?? "")
    if (!(FAILURE_REASONS as readonly string[]).includes(reason)) {
      return refuse(`reason is one of ${FAILURE_REASONS.join(", ")}`)
    }
    const done = await reviewedUrls(job)
    if (done.get(endpoint.url)?.outcome === "reviewed") {
      return refuse("This endpoint already has its review.")
    }
    const detail = String(input.detail ?? "").trim().slice(0, 200)
    // Our wallet running dry isn't the endpoint's failure.
    if (reason === "payment_failed_not_charged" && isShort(detail)) {
      return shortOf(`the agent reported ${endpoint.url} failing for insufficient funds`)
    }
    await deps.store.saveSeedingResult({
      id: `sres_${randomUUID()}`,
      requestId: job.id,
      url: endpoint.url,
      outcome: "failed",
      reviewId: null,
      detail: `${reason}: ${detail}`,
    })
    return ok({ recorded: true })
  }

  return async function run(
    job: SeedingRequest,
    name: string,
    input: Record<string, unknown>
  ): Promise<ToolOutput> {
    try {
      switch (name) {
        case "get_job":
          return await getJob(job)
        case "paid_call":
          return await paidCall(job, input)
        case "fetch_page":
          return await fetchPage(job, input)
        case "submit_review":
          return await submitReview(job, input)
        case "report_failure":
          return await reportFailure(job, input)
        default:
          return refuse(`Unknown tool ${name}`)
      }
    } catch (error) {
      console.error(`seeding tool ${name} failed: ${(error as Error).message}`)
      return refuse(`The tool failed on our side: ${(error as Error).message.split("\n")[0].slice(0, 200)}`)
    }
  }
}
