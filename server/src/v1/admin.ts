import {
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "node:crypto"
import type { Context } from "hono"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"
import { hashKey, type SendCode } from "./accounts.ts"
import { clientIp, rateLimiter } from "./limits.ts"
import { seedingView } from "./merchants.ts"
import { isSeeded } from "./seed.ts"
import type {
  ApiReview,
  ApiReviewStore,
  ApiUser,
  MerchantClaim,
  MerchantEvent,
  MerchantInvite,
  PaymentFailure,
  ProviderKey,
  SeedCredit,
  SeedingCall,
  SeedingRequest,
  UsageClient,
  UsageDay,
  UsageUser,
} from "./store.ts"

// The admin dashboard's API: an emailed code for anyone on ADMIN_EMAILS, then a
// week-long session token that reads who signed up and what they did.

const DAY_MS = 86_400_000
const SESSION_MS = 7 * DAY_MS
const CODE_TTL_MS = 10 * 60_000
const RESEND_AFTER_MS = 60_000
const MAX_ATTEMPTS = 5
const DAYS_SHOWN = 30

export const parseAdminEmails = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean)

const RESULT_WORDS: Record<string, string> = {
  full: "worked",
  partial: "partly worked",
  none: "returned nothing",
}

export interface AdminInput {
  users: ApiUser[]
  reviews: ApiReview[]
  failures: PaymentFailure[]
  byDay: UsageDay[]
  byUser: UsageUser[]
  clients: UsageClient[]
}

const dayOf = (date: Date) => date.toISOString().slice(0, 10)

// A user counts as active on a day when they signed up, made a signed-in API
// request, posted a review or reported a failed payment. Days are UTC.
export function buildAdminStats(input: AdminInput, now = new Date()) {
  const days = Array.from({ length: DAYS_SHOWN }, (_, i) =>
    dayOf(new Date(now.getTime() - (DAYS_SHOWN - 1 - i) * DAY_MS))
  )
  const ago = (n: number) => new Date(now.getTime() - n * DAY_MS)
  const emailOf = new Map(input.users.map((user) => [user.id, user.email]))

  const activeOn = new Map<string, Set<string>>()
  const everActive = new Set<string>()
  const lastActive = new Map<string, Date>()
  const mark = (userId: string | null, day: string, at?: Date) => {
    if (!userId) return
    everActive.add(userId)
    const set = activeOn.get(day) ?? new Set()
    set.add(userId)
    activeOn.set(day, set)
    if (at && at > (lastActive.get(userId) ?? new Date(0))) {
      lastActive.set(userId, at)
    }
  }
  for (const user of input.users) {
    mark(user.id, dayOf(user.createdAt), user.createdAt)
  }
  for (const row of input.byDay) mark(row.userId, row.day)
  for (const row of input.byUser)
    mark(row.userId, dayOf(row.lastAt), row.lastAt)
  for (const row of input.reviews)
    mark(row.userId, dayOf(row.createdAt), row.createdAt)
  for (const row of input.failures) {
    mark(row.userId, dayOf(row.createdAt), row.createdAt)
  }

  const activeIn = (count: number) => {
    const set = new Set<string>()
    for (const day of days.slice(-count)) {
      for (const id of activeOn.get(day) ?? []) set.add(id)
    }
    return set.size
  }

  const countBy = <T>(rows: T[], key: (row: T) => string | null) => {
    const counts = new Map<string, number>()
    for (const row of rows) {
      const k = key(row)
      if (k) counts.set(k, (counts.get(k) ?? 0) + 1)
    }
    return counts
  }
  const signupsOn = countBy(input.users, (u) => dayOf(u.createdAt))
  const reviewsOn = countBy(input.reviews, (r) => dayOf(r.createdAt))
  const requestsOn = new Map<string, number>()
  for (const row of input.byDay) {
    requestsOn.set(row.day, (requestsOn.get(row.day) ?? 0) + row.requests)
  }

  const reviewsBy = countBy(input.reviews, (r) => r.userId)
  const seededBy = countBy(input.reviews.filter(isSeeded), (r) => r.userId)
  const failuresBy = countBy(input.failures, (f) => f.userId)
  const requestsBy = new Map(
    input.byUser.map((row) => [row.userId, row.requests])
  )

  const kinds = new Map<string, { signed_in: number; anonymous: number }>()
  for (const row of input.byDay) {
    const entry = kinds.get(row.kind) ?? { signed_in: 0, anonymous: 0 }
    if (row.userId) entry.signed_in += row.requests
    else entry.anonymous += row.requests
    kinds.set(row.kind, entry)
  }
  const requests30 = input.byDay.reduce((sum, row) => sum + row.requests, 0)
  const anonymous30 = input.byDay
    .filter((row) => !row.userId)
    .reduce((sum, row) => sum + row.requests, 0)

  const who = (userId: string | null, wallet?: string) =>
    (userId && emailOf.get(userId)) ??
    (wallet ? `${wallet.slice(0, 6)}…${wallet.slice(-4)}` : null)
  const activity = [
    ...input.users.map((user) => ({
      at: user.createdAt,
      type: "signup" as const,
      who: user.email,
      title: "Signed up",
      detail: null as string | null,
      seeded: false,
    })),
    ...input.reviews.map((row) => ({
      at: row.createdAt,
      type: "review" as const,
      who: who(row.userId, row.wallet),
      title: `${row.domain}${row.path === "/" ? "" : row.path}`,
      detail: [
        row.task,
        RESULT_WORDS[row.result] ?? row.result,
        row.priceUsd != null ? `$${Number(row.priceUsd.toPrecision(2))}` : null,
      ]
        .filter(Boolean)
        .join(" · "),
      seeded: isSeeded(row),
    })),
    ...input.failures.map((row) => ({
      at: row.createdAt,
      type: "failure_report" as const,
      who: who(row.userId),
      title: `${row.domain}${row.path === "/" ? "" : row.path}`,
      detail: [row.task, row.error.replaceAll("_", " ")]
        .filter(Boolean)
        .join(" · "),
      seeded: false,
    })),
  ]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, 40)

  return {
    generated_at: now.toISOString(),
    active: {
      dau: activeIn(1),
      wau: activeIn(7),
      mau: activeIn(30),
      tau: everActive.size,
    },
    totals: {
      users: input.users.length,
      users_last_7_days: input.users.filter((u) => u.createdAt >= ago(7))
        .length,
      auto_review_on: input.users.filter((u) => u.autoReview).length,
      reviews: input.reviews.length,
      reviews_seeded: input.reviews.filter(isSeeded).length,
      reviews_last_7_days: input.reviews.filter((r) => r.createdAt >= ago(7))
        .length,
      reviews_without_account: input.reviews.filter((r) => !r.userId).length,
      failure_reports: input.failures.length,
      requests_last_30_days: requests30,
      anonymous_requests_last_30_days: anonymous30,
    },
    daily: days.map((day) => ({
      day,
      active: activeOn.get(day)?.size ?? 0,
      signups: signupsOn.get(day) ?? 0,
      reviews: reviewsOn.get(day) ?? 0,
      requests: requestsOn.get(day) ?? 0,
    })),
    people: input.users
      .map((user) => ({
        email: user.email,
        signed_up_at: user.createdAt.toISOString(),
        last_active_at: (
          lastActive.get(user.id) ?? user.createdAt
        ).toISOString(),
        reviews: reviewsBy.get(user.id) ?? 0,
        seeded_reviews: seededBy.get(user.id) ?? 0,
        failure_reports: failuresBy.get(user.id) ?? 0,
        requests: requestsBy.get(user.id) ?? 0,
        auto_review: user.autoReview,
      }))
      .sort((a, b) => b.last_active_at.localeCompare(a.last_active_at)),
    activity: activity.map((event) => ({
      ...event,
      at: event.at.toISOString(),
    })),
    requests_by_kind: [...kinds]
      .map(([kind, counts]) => ({ kind, ...counts }))
      .sort((a, b) => b.signed_in + b.anonymous - (a.signed_in + a.anonymous)),
    clients: input.clients.map((row) => ({
      client: row.client ?? "unknown",
      requests: row.requests,
    })),
  }
}

export type AdminStats = ReturnType<typeof buildAdminStats>

export interface MerchantInput {
  claims: MerchantClaim[]
  events: MerchantEvent[]
  keys: ProviderKey[]
  seeding: SeedingRequest[]
  invites?: MerchantInvite[]
  credits?: SeedCredit[]
  // The team's own emails: their test runs aren't counted as paying.
  internal?: Set<string>
}

// Runs that went to the seeding agent, paid or free.
const RAN = ["queued", "running", "done", "failed"]
const isPaid = (request: SeedingRequest) =>
  request.paidAt !== null && (request.priceUsd ?? 0) > 0
const cents = (value: number) => Math.round(value * 100) / 100

// Who the merchants are and what they did. A merchant's first day is their
// first event, claim or key, so people who joined before events were logged
// still count.
export function buildMerchantStats(input: MerchantInput, now = new Date()) {
  const days = Array.from({ length: DAYS_SHOWN }, (_, i) =>
    dayOf(new Date(now.getTime() - (DAYS_SHOWN - 1 - i) * DAY_MS))
  )
  type Account = {
    email: string
    first: Date
    last: Date
    method: string | null
    events: number
  }
  const accounts = new Map<string, Account>()
  const touch = (email: string, at: Date | null | undefined) => {
    if (!at) return
    const account =
      accounts.get(email) ??
      ({ email, first: at, last: at, method: null, events: 0 } as Account)
    if (at < account.first) account.first = at
    if (at > account.last) account.last = at
    accounts.set(email, account)
  }
  // Oldest first, so the latest sign-in method wins.
  for (const event of [...input.events].reverse()) {
    touch(event.email, event.createdAt)
    const account = accounts.get(event.email)!
    account.events += 1
    if (event.kind === "signed_in") account.method = event.detail
  }
  for (const claim of input.claims) {
    touch(claim.email, claim.createdAt)
    touch(claim.email, claim.verifiedAt)
  }
  for (const key of input.keys) {
    touch(key.email, key.createdAt)
    touch(key.email, key.lastUsedAt)
  }
  for (const request of input.seeding) touch(request.email, request.createdAt)

  const claimsBy = new Map<string, MerchantClaim[]>()
  for (const claim of input.claims) {
    claimsBy.set(claim.email, [...(claimsBy.get(claim.email) ?? []), claim])
  }
  const live = input.keys.filter((key) => !key.revokedAt)
  const appsBy = new Map<string, string[]>()
  const keysBy = new Map<string, number>()
  for (const key of live) {
    if (key.name) appsBy.set(key.email, [...(appsBy.get(key.email) ?? []), key.name])
    else keysBy.set(key.email, (keysBy.get(key.email) ?? 0) + 1)
  }
  const seedingBy = new Map<string, number>()
  for (const request of input.seeding) {
    seedingBy.set(request.email, (seedingBy.get(request.email) ?? 0) + 1)
  }
  const signupsOn = new Map<string, number>()
  for (const account of accounts.values()) {
    const day = dayOf(account.first)
    signupsOn.set(day, (signupsOn.get(day) ?? 0) + 1)
  }
  const list = [...accounts.values()]
  const verified = input.claims.filter((claim) => claim.status === "verified")
  const internal = input.internal ?? new Set<string>()

  // A merchant is verified from their first verified API.
  const verifiedSince = new Map<string, Date>()
  for (const claim of verified) {
    const at = claim.verifiedAt ?? claim.createdAt
    const first = verifiedSince.get(claim.email)
    if (!first || at < first) verifiedSince.set(claim.email, at)
  }
  // Tested: a test run finished for them, or an older free request was seeded.
  const tested = new Set(
    input.seeding
      .filter((request) => ["done", "seeded"].includes(request.status))
      .map((request) => request.email)
  )
  const paying = new Set(
    input.seeding
      .filter((request) => isPaid(request) && !internal.has(request.email))
      .map((request) => request.email)
  )
  const runsOn = new Map<string, number>()
  for (const request of input.seeding) {
    if (!request.paidAt || !RAN.includes(request.status)) continue
    const day = dayOf(request.paidAt)
    runsOn.set(day, (runsOn.get(day) ?? 0) + 1)
  }
  const verificationsOn = new Map<string, number>()
  for (const at of verifiedSince.values()) {
    verificationsOn.set(dayOf(at), (verificationsOn.get(dayOf(at)) ?? 0) + 1)
  }
  const verifiedBy = (day: string) =>
    [...verifiedSince.values()].filter((at) => dayOf(at) <= day).length
  const invites = input.invites ?? []
  const credits = input.credits ?? []

  return {
    totals: {
      merchants: list.length,
      merchants_last_7_days: list.filter(
        (account) => account.first.getTime() >= now.getTime() - 7 * DAY_MS
      ).length,
      claims: input.claims.length,
      verified: verified.length,
      pending: input.claims.length - verified.length,
      connected_apps: live.filter((key) => key.name).length,
      keys: live.filter((key) => !key.name).length,
      seeding_open: input.seeding.filter((request) =>
        ["open", "queued", "running"].includes(request.status)
      )
        .length,
      verified_merchants: verifiedSince.size,
      verified_merchants_last_7_days: [...verifiedSince.values()].filter(
        (at) => at.getTime() >= now.getTime() - 7 * DAY_MS
      ).length,
      tested_merchants: tested.size,
      paying_merchants: paying.size,
      test_runs: input.seeding.filter(
        (request) => request.paidAt && RAN.includes(request.status)
      ).length,
      free_runs: input.seeding.filter(
        (request) =>
          request.paidAt &&
          RAN.includes(request.status) &&
          (request.priceUsd ?? 0) === 0
      ).length,
      invites_accepted: invites.length,
      invites_rewarded: invites.filter((invite) => invite.status === "rewarded")
        .length,
      free_seeds_granted: credits
        .filter((credit) => credit.endpoints > 0)
        .reduce((sum, credit) => sum + credit.endpoints, 0),
      free_seeds_used: -credits
        .filter((credit) => credit.endpoints < 0)
        .reduce((sum, credit) => sum + credit.endpoints, 0),
    },
    // Signed up, then each step after it, by merchant.
    funnel: [
      { step: "signed_up", merchants: list.length },
      {
        step: "claimed",
        merchants: new Set(input.claims.map((claim) => claim.email)).size,
      },
      { step: "verified", merchants: verifiedSince.size },
      { step: "tested", merchants: tested.size },
      { step: "paid", merchants: paying.size },
    ],
    daily: days.map((day) => ({
      day,
      signups: signupsOn.get(day) ?? 0,
      verifications: verificationsOn.get(day) ?? 0,
      verified_total: verifiedBy(day),
      runs: runsOn.get(day) ?? 0,
    })),
    accounts: list
      .map((account) => ({
        email: account.email,
        first_seen_at: account.first.toISOString(),
        last_active_at: account.last.toISOString(),
        sign_in: account.method,
        apis: (claimsBy.get(account.email) ?? []).map((claim) => ({
          domain: claim.domain,
          status: claim.status,
        })),
        apps: [...new Set(appsBy.get(account.email) ?? [])],
        keys: keysBy.get(account.email) ?? 0,
        seeding_requests: seedingBy.get(account.email) ?? 0,
        actions: account.events,
      }))
      .sort((a, b) => b.last_active_at.localeCompare(a.last_active_at)),
    events: input.events.slice(0, 80).map((event) => ({
      at: event.createdAt.toISOString(),
      email: event.email,
      kind: event.kind,
      domain: event.domain,
      detail: event.detail,
    })),
  }
}

export interface RevenueInput {
  seeding: SeedingRequest[]
  calls: SeedingCall[]
  internal?: Set<string>
}

// What merchants paid for test runs, and what running them cost. A payment
// counts on the day it was confirmed. The team's own test payments are listed
// but kept out of revenue; every run's costs count, free and test runs too.
export function buildRevenue(input: RevenueInput, now = new Date()) {
  const days = Array.from({ length: DAYS_SHOWN }, (_, i) =>
    dayOf(new Date(now.getTime() - (DAYS_SHOWN - 1 - i) * DAY_MS))
  )
  const internal = input.internal ?? new Set<string>()
  const spentOn = new Map<string, number>()
  for (const call of input.calls) {
    spentOn.set(call.requestId, (spentOn.get(call.requestId) ?? 0) + (call.priceUsd ?? 0))
  }
  const paid = input.seeding
    .filter(isPaid)
    .sort((a, b) => (b.paidAt as Date).getTime() - (a.paidAt as Date).getTime())
  const external = paid.filter((request) => !internal.has(request.email))
  const total = (rows: SeedingRequest[]) =>
    cents(rows.reduce((sum, request) => sum + (request.priceUsd ?? 0), 0))
  const since = (n: number) =>
    external.filter(
      (request) => (request.paidAt as Date).getTime() >= now.getTime() - n * DAY_MS
    )
  const byDay = new Map<string, number>()
  for (const request of external) {
    const day = dayOf(request.paidAt as Date)
    byDay.set(day, (byDay.get(day) ?? 0) + (request.priceUsd ?? 0))
  }
  const ran = input.seeding.filter((request) => RAN.includes(request.status))
  const callSpend = cents(ran.reduce((sum, request) => sum + (spentOn.get(request.id) ?? 0), 0))
  const agentCost = cents(ran.reduce((sum, request) => sum + (request.costUsd ?? 0), 0))
  const allTime = total(external)
  let running = cents(
    external
      .filter((request) => dayOf(request.paidAt as Date) < days[0])
      .reduce((sum, request) => sum + (request.priceUsd ?? 0), 0)
  )
  return {
    totals: {
      all_time_usd: allTime,
      last_30_days_usd: total(since(30)),
      last_7_days_usd: total(since(7)),
      paid_runs: external.length,
      paying_merchants: new Set(external.map((request) => request.email)).size,
      average_run_usd: external.length ? cents(allTime / external.length) : 0,
      internal_usd: total(paid.filter((request) => internal.has(request.email))),
      call_spend_usd: callSpend,
      agent_cost_usd: agentCost,
      net_usd: cents(allTime - callSpend - agentCost),
    },
    daily: days.map((day) => {
      const usd = cents(byDay.get(day) ?? 0)
      running = cents(running + usd)
      return { day, usd, total_usd: running }
    }),
    payments: paid.map((request) => ({
      id: request.id,
      domain: request.domain,
      email: request.email,
      amount_usd: request.priceUsd as number,
      paid_at: (request.paidAt as Date).toISOString(),
      transaction: request.paymentTransaction ?? null,
      pay_to: request.payTo ?? null,
      endpoints: request.endpoints.length,
      status: request.status,
      call_spend_usd: cents(spentOn.get(request.id) ?? 0),
      agent_cost_usd: request.costUsd ?? null,
      internal: internal.has(request.email),
    })),
  }
}

export function adminRoutes(deps: {
  store: ApiReviewStore
  secret: string
  sendCode: SendCode | null
  adminEmails: string[]
  // More of the team's own emails: counted as team, never let in.
  teamEmails?: string[]
  now?: () => Date
}) {
  const app = new Hono()
  const admins = new Set(parseAdminEmails(deps.adminEmails.join(",")))
  // Whose test runs and payments are the team's own, not merchants'.
  const team = new Set([
    ...admins,
    ...parseAdminEmails((deps.teamEmails ?? []).join(",")),
  ])
  const now = deps.now ?? (() => new Date())
  const hit = rateLimiter()
  const Email = z.email().max(254).toLowerCase()
  const codeKey = (email: string) => `admin:${email}`
  const codeHash = (email: string, code: string) =>
    createHmac("sha256", deps.secret)
      .update(`${codeKey(email)}:${code}`)
      .digest("hex")

  const limited = (c: Context, kind: string, perMinute: number) => {
    const ip = clientIp((name) => c.req.header(name))
    return !hit(`admin-${kind}:${ip}`, perMinute).allowed
  }

  async function session(c: Context) {
    const token = /^Bearer (ads_[\w-]{20,})$/.exec(
      c.req.header("authorization") ?? ""
    )?.[1]
    if (!token) return null
    const tokenHash = hashKey(token)
    const row = await deps.store.adminSession(tokenHash)
    if (!row || row.expiresAt < now() || !admins.has(row.email)) return null
    return row
  }

  app.post("/start", bodyLimit({ maxSize: 2048 }), async (c) => {
    const body = z
      .object({ email: Email })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'Send {"email": "..."}' }, 400)
    if (admins.size === 0 || !deps.sendCode) {
      return c.json({ error: "Admin sign-in isn't set up" }, 503)
    }
    if (limited(c, "start", 5)) {
      return c.json({ error: "Too many tries. Wait a minute." }, 429)
    }
    const { email } = body.data
    // Same answer either way, so the form doesn't reveal who is an admin.
    const sent = { sent: true, expires_in_seconds: CODE_TTL_MS / 1000 }
    if (!admins.has(email)) return c.json(sent)
    const existing = await deps.store.getCode(codeKey(email))
    if (
      existing &&
      now().getTime() - existing.sentAt.getTime() < RESEND_AFTER_MS
    ) {
      return c.json({ error: "A code was just sent. Check your email." }, 429)
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0")
    await deps.store.saveCode({
      email: codeKey(email),
      codeHash: codeHash(email, code),
      expiresAt: new Date(now().getTime() + CODE_TTL_MS),
      attempts: 0,
      sentAt: now(),
    })
    try {
      await deps.sendCode(email, code, "admin")
    } catch (error) {
      console.error(`admin code email failed: ${(error as Error).message}`)
      await deps.store.deleteCode(codeKey(email))
      return c.json({ error: "Could not send the email. Try again." }, 502)
    }
    return c.json(sent)
  })

  app.post("/verify", bodyLimit({ maxSize: 2048 }), async (c) => {
    const body = z
      .object({ email: Email, code: z.string().regex(/^\d{6}$/) })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) {
      return c.json({ error: 'Send {"email": "...", "code": "123456"}' }, 400)
    }
    if (limited(c, "verify", 10)) {
      return c.json({ error: "Too many tries. Wait a minute." }, 429)
    }
    const { email, code } = body.data
    const saved = admins.has(email)
      ? await deps.store.getCode(codeKey(email))
      : null
    if (!saved || saved.expiresAt < now()) {
      return c.json({ error: "That code has expired. Ask for a new one." }, 401)
    }
    if (saved.attempts >= MAX_ATTEMPTS) {
      return c.json({ error: "Too many tries. Ask for a new code." }, 429)
    }
    const expected = Buffer.from(saved.codeHash)
    const given = Buffer.from(codeHash(email, code))
    if (!timingSafeEqual(expected, given)) {
      await deps.store.bumpCodeAttempts(codeKey(email))
      return c.json({ error: "That code is not right." }, 401)
    }
    await deps.store.deleteCode(codeKey(email))
    const token = `ads_${randomBytes(32).toString("base64url")}`
    const expiresAt = new Date(now().getTime() + SESSION_MS)
    await deps.store.saveAdminSession({
      tokenHash: hashKey(token),
      email,
      expiresAt,
    })
    return c.json({ token, email, expires_at: expiresAt.toISOString() })
  })

  app.get("/stats", async (c) => {
    const signedIn = await session(c)
    if (!signedIn) return c.json({ error: "Sign in again" }, 401)
    const at = now()
    const [users, reviews, failures, byDay, byUser, clients] =
      await Promise.all([
        deps.store.listUsers(),
        deps.store.listRecent(100_000),
        deps.store.listPaymentFailures(),
        deps.store.usageByDay(
          new Date(Date.parse(dayOf(at)) - (DAYS_SHOWN - 1) * DAY_MS)
        ),
        deps.store.usageByUser(),
        deps.store.usageClients(new Date(at.getTime() - 7 * DAY_MS), 8),
      ])
    const [claims, seeding, events] = await Promise.all([
      deps.store.claimsFor({}),
      deps.store.seedingRequests(),
      deps.store.merchantEvents(5000),
    ])
    // Keys are looked up per merchant; there are few merchants.
    const emails = [
      ...new Set([...claims, ...events, ...seeding].map((row) => row.email)),
    ]
    const [keys, invites, credits, calls] = await Promise.all([
      Promise.all(emails.map((email) => deps.store.providerKeys(email))).then(
        (rows) => rows.flat()
      ),
      Promise.all(emails.map((email) => deps.store.invitesFrom(email))).then(
        (rows) => rows.flat()
      ),
      Promise.all(emails.map((email) => deps.store.seedCredits(email))).then(
        (rows) => rows.flat()
      ),
      Promise.all(
        seeding
          .filter((request) => RAN.includes(request.status))
          .map((request) => deps.store.seedingCalls(request.id))
      ).then((rows) => rows.flat()),
    ])
    const seedingResults = await deps.store.seedingResults(
      seeding.map((request) => request.id)
    )
    // Per claimed API: its reviews, and its latest seeding request.
    const reviewsOn = new Map<string, { all: number; seeded: number }>()
    for (const review of reviews) {
      const tally = reviewsOn.get(review.domain) ?? { all: 0, seeded: 0 }
      tally.all += 1
      if (isSeeded(review)) tally.seeded += 1
      reviewsOn.set(review.domain, tally)
    }
    const latestSeeding = new Map<string, SeedingRequest>()
    for (const request of seeding) {
      const latest = latestSeeding.get(request.domain)
      if (!latest || request.createdAt > latest.createdAt) {
        latestSeeding.set(request.domain, request)
      }
    }
    c.header("Cache-Control", "no-store")
    return c.json({
      admin_email: signedIn.email,
      ...buildAdminStats(
        { users, reviews, failures, byDay, byUser, clients },
        at
      ),
      merchants: {
        ...buildMerchantStats(
          { claims, events, keys, seeding, invites, credits, internal: team },
          at
        ),
        claims: claims.map((claim) => ({
          domain: claim.domain,
          email: claim.email,
          status: claim.status,
          method: claim.method,
          created_at: claim.createdAt.toISOString(),
          verified_at: claim.verifiedAt?.toISOString() ?? null,
          reviews: reviewsOn.get(claim.domain)?.all ?? 0,
          seeded_reviews: reviewsOn.get(claim.domain)?.seeded ?? 0,
          seeding: latestSeeding.get(claim.domain)?.status ?? null,
        })),
        seeding_requests: seeding.map((request) => ({
          ...seedingView(request, seedingResults),
          error: request.error ?? null,
        })),
      },
      revenue: buildRevenue({ seeding, calls, internal: team }, at),
    })
  })

  // Marks a merchant's seeding request. "queued" hands it to the seeding
  // agent: a free pilot run of a request from before paid seeding, or a retry
  // of a failed run.
  app.post("/seeding/:id", bodyLimit({ maxSize: 1024 }), async (c) => {
    if (!(await session(c))) return c.json({ error: "Sign in again" }, 401)
    const body = z
      .object({
        status: z.enum(["open", "seeded", "declined", "queued", "failed"]),
      })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success)
      return c.json(
        { error: "status is open, seeded, declined, queued or failed" },
        400
      )
    const updated = await deps.store.setSeedingStatus(
      c.req.param("id"),
      body.data.status
    )
    return updated
      ? c.json(seedingView(updated))
      : c.json({ error: "No such request" }, 404)
  })

  app.post("/logout", async (c) => {
    const row = await session(c)
    if (row) await deps.store.deleteAdminSession(row.tokenHash)
    return c.json({ signed_out: true })
  })

  return app
}
