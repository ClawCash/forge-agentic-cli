import {
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from "node:crypto"
import { resolveTxt as dnsResolveTxt } from "node:dns/promises"
import type { Context } from "hono"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"
import {
  hashKey,
  type Notify,
  type SendCode,
  type SendEmail,
} from "./accounts.ts"
import { ChainUnavailableError, type FindPayments, priceUsd } from "./chains.ts"
import { domainHealth } from "./health.ts"
import { headToHeadView } from "./head-to-head.ts"
import { trustFor } from "./trust.ts"
import {
  applySeeds,
  INVITE_CODE,
  INVITE_SEEDS,
  MAX_REWARDED_INVITES,
  newInviteCode,
  runCreditId,
  seedBalance,
  siteOf,
} from "./credits.ts"
import { type DiscoverEndpoints, endpointDiscoverer } from "./discover.ts"
import { chainRefunds, type FindRefund } from "./chains.ts"
import { attachRefund, refundView } from "./refunds.ts"
import { clientIp, rateLimiter } from "./limits.ts"
import { approveGrant, clientFor, OauthError } from "./oauth.ts"
import type {
  ApiReviewStore,
  MerchantClaim,
  MerchantProfile,
  ProviderKey,
  SeedingRequest,
  ServiceProfile,
} from "./store.ts"
import {
  ACTIVE_SEEDING,
  coveringPayments,
  quoteUsd,
  RUN_NOT_RESULT,
  SEED_CALLS_PER_ENDPOINT,
  SEED_MAX_ENDPOINTS,
  SEED_MAX_PRICE_USD,
  SEED_NOTES_MAX,
  type SeedingConfig,
  seedingView,
} from "./seeding.ts"
import {
  type DaimoClient,
  daimoPayment,
  daimoSignatureValid,
  type SeedingPayment,
  type X402Checkout,
} from "./seeding-pay.ts"
import { assertPublicHttps, locate, type ReadTerms } from "./terms.ts"

// Merchants sign in with an emailed code, claim their API's domain, prove it
// by showing the claim's code on that domain, then edit the API's profile and
// ask 402reviews to seed reviews of a few cheap endpoints. None of this ever
// changes a rating or hides a review.

const DAY_MS = 86_400_000
const SESSION_MS = 30 * DAY_MS
const CODE_TTL_MS = 10 * 60_000
const RESEND_AFTER_MS = 60_000
const MAX_ATTEMPTS = 5
const MAX_CLAIMS_PER_EMAIL = 20
const MAX_PROVIDER_KEYS = 5

// What a merchant sees about one of their provider keys. Never the key itself.
function providerKeyView(key: ProviderKey) {
  return {
    id: key.id,
    prefix: key.prefix,
    // The app that made it by signing in, or null for a key made by hand.
    name: key.name ?? null,
    created_at: key.createdAt.toISOString(),
    last_used_at: key.lastUsedAt?.toISOString() ?? null,
  }
}

export {
  SEED_MAX_ENDPOINTS,
  SEED_MAX_PRICE_USD,
  SEED_NOTES_MAX,
  seedingView,
} from "./seeding.ts"

// Where a domain can show a claim's code. Names are about the job, not the
// brand, and more can be added later without breaking verified claims.
export const VERIFY_NAMES = [
  {
    record: "_api-reviews",
    file: "api-reviews.txt",
    prefix: "api-reviews-verification=",
  },
]

export function verificationSteps(domain: string, code: string) {
  const name = VERIFY_NAMES[0]
  return {
    code,
    dns: {
      type: "TXT",
      name: `${name.record}.${domain}`,
      value: `${name.prefix}${code}`,
    },
    file: {
      url: `https://${domain}/.well-known/${name.file}`,
      contents: `${name.prefix}${code}`,
    },
  }
}

export type ResolveTxt = (name: string) => Promise<string[][]>

export async function checkOwnership(
  domain: string,
  code: string,
  deps: {
    resolveTxt: ResolveTxt
    fetcher: typeof fetch
    assertPublic: (url: string) => Promise<void>
  }
): Promise<{ method: "dns" | "file" } | { error: string }> {
  for (const name of VERIFY_NAMES) {
    const expected = `${name.prefix}${code}`
    const records = await deps
      .resolveTxt(`${name.record}.${domain}`)
      .catch(() => [] as string[][])
    if (records.some((chunks) => chunks.join("").trim() === expected)) {
      return { method: "dns" }
    }
    const url = `https://${domain}/.well-known/${name.file}`
    try {
      await deps.assertPublic(url)
      const res = await deps.fetcher(url, {
        redirect: "manual",
        headers: { "User-Agent": "402reviews-verify/1" },
        signal: AbortSignal.timeout(8000),
      })
      if (res.ok) {
        const text = (await res.text()).slice(0, 4096)
        if (
          text
            .split(/\s+/)
            .some((token) => token === expected || token === code)
        ) {
          return { method: "file" }
        }
      }
    } catch {}
  }
  const steps = verificationSteps(domain, code)
  return {
    error: `The code isn't showing yet. Add the TXT record at ${steps.dns.name} or the file at ${steps.file.url}, then check again. DNS changes can take a few minutes.`,
  }
}

const HOST =
  /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

// The domain a merchant typed, as a bare hostname, or null.
export function claimDomain(input: string) {
  try {
    const { domain } = locate(input.trim())
    return HOST.test(domain) ? domain : null
  } catch {
    return null
  }
}

const iso = (date: Date | null) => (date ? date.toISOString() : null)

export function profileView(profile: MerchantProfile | undefined) {
  return profile
    ? {
        name: profile.name,
        description: profile.description,
        docs_url: profile.docsUrl,
        spec_url: profile.specUrl,
        pricing_url: profile.pricingUrl,
        contact_email: profile.contactEmail,
        updated_at: iso(profile.updatedAt),
      }
    : null
}


export function merchantRoutes(deps: {
  store: ApiReviewStore
  secret: string
  sendCode: SendCode | null
  notify?: Notify | null
  // Emails one merchant, such as a seeding confirmation.
  sendEmail?: SendEmail | null
  readTerms: ReadTerms
  // Finds a domain's paid endpoints for the seeding picker.
  discover?: DiscoverEndpoints
  // Reads refunds on chain, when an owner attaches one to a review.
  findRefund?: FindRefund
  // Confirms a provider's USDC payment for a seeding run.
  findPayments?: FindPayments
  // Where seeding is paid and what a run costs. Paid seeding is off without
  // a payout address.
  seeding?: SeedingConfig
  // Agents pay a run with x402; people can pay through Daimo's checkout.
  x402?: X402Checkout | null
  daimo?: DaimoClient | null
  daimoWebhookSecret?: string | null
  resolveTxt?: ResolveTxt
  fetch?: typeof fetch
  assertPublic?: (url: string) => Promise<void>
  // "Continue with Google", when GOOGLE_CLIENT_ID and _SECRET are set.
  google?: { clientId: string; clientSecret: string } | null
  // This API's public address, the issuer apps sign in against.
  baseUrl?: string
  now?: () => Date
}) {
  const app = new Hono()
  const now = deps.now ?? (() => new Date())
  const discover =
    deps.discover ??
    endpointDiscoverer({
      readTerms: deps.readTerms,
      priceUsd,
      fetcher: deps.fetch ?? fetch,
      assertPublic: deps.assertPublic ?? assertPublicHttps,
    })
  const hit = rateLimiter()
  const Email = z.email().max(254).toLowerCase()
  const codeKey = (email: string) => `merchant:${email}`
  const codeHash = (email: string, code: string) =>
    createHmac("sha256", deps.secret)
      .update(`${codeKey(email)}:${code}`)
      .digest("hex")
  const limited = (c: Context, kind: string, perMinute: number, who = "") =>
    !hit(
      `merchant-${kind}:${who || clientIp((name) => c.req.header(name))}`,
      perMinute
    ).allowed

  // A seeding request as the page and agents see it, with its ways to pay.
  const view = (
    request: SeedingRequest,
    results: Parameters<typeof seedingView>[1] = [],
    reviews?: Parameters<typeof seedingView>[3]
  ) => seedingView(request, results, { apiUrl: deps.baseUrl, daimo: Boolean(deps.daimo) }, reviews)

  // For the admin dashboard. A failure here never fails the request.
  const record = (email: string, kind: string, domain: string | null = null, detail: string | null = null) =>
    deps.store
      .recordMerchantEvent({ id: randomUUID(), email, kind, domain, detail })
      .catch((error: Error) => console.error(`merchant event failed: ${error.message}`))

  async function sessionEmail(c: Context) {
    const token = /^Bearer (mrs_[\w-]{20,})$/.exec(
      c.req.header("authorization") ?? ""
    )?.[1]
    if (!token) return null
    const row = await deps.store.merchantSession(hashKey(token))
    return row && row.expiresAt > now() ? row.email : null
  }

  // The signed-in merchant's claim to a domain, if any.
  async function claimOf(email: string, domain: string) {
    const claims = await deps.store.claimsFor({ domain })
    return {
      mine: claims.find((claim) => claim.email === email) ?? null,
      takenByOther: claims.some(
        (claim) => claim.status === "verified" && claim.email !== email
      ),
    }
  }

  async function claimView(claim: MerchantClaim) {
    const verified = claim.status === "verified"
    const [profile, requests, failures, domainReviews, healthRows, site] = verified
      ? await Promise.all([
          deps.store.merchantProfiles([claim.domain]),
          deps.store.seedingRequests({ domain: claim.domain }),
          deps.store.listPaymentFailures([claim.domain]),
          deps.store.listByDomains([claim.domain]),
          deps.store.listHealthByDomains([claim.domain]),
          deps.store.getProfiles([claim.domain]),
        ])
      : [
          new Map<string, MerchantProfile>(),
          [] as SeedingRequest[],
          [] as Awaited<ReturnType<ApiReviewStore["listPaymentFailures"]>>,
          [],
          [],
          new Map<string, ServiceProfile>(),
        ]
    const listing = site.get(claim.domain)
    const results = await deps.store.seedingResults(requests.map((r) => r.id))
    // The reviews each run published, for its report.
    const reviewIds = [...new Set(results.flatMap((r) => (r.reviewId ? [r.reviewId] : [])))]
    const found = await Promise.all(reviewIds.map((id) => deps.store.getReview(id).catch(() => null)))
    const reviews = new Map(found.flatMap((review) => (review ? [[review.id, review] as const] : [])))
    return {
      domain: claim.domain,
      status: claim.status,
      method: claim.method,
      created_at: iso(claim.createdAt),
      checked_at: iso(claim.checkedAt),
      verified_at: iso(claim.verifiedAt),
      last_error: claim.lastError,
      ...(!verified && {
        verification: verificationSteps(claim.domain, claim.code),
      }),
      ...(verified && {
        profile: profileView(profile.get(claim.domain)),
        // What the API's own site says: its name, a line about it and its icon.
        listing: {
          name: listing?.name ?? null,
          description: listing?.description ?? null,
          icon_url: listing?.iconData ? `${deps.baseUrl}/v1/services/${claim.domain}/icon` : null,
        },
        seeding_requests: requests.map((request) =>
          view(request, results, reviews)
        ),
        // Payments agents say failed without a charge. Unverified, so they
        // never move a rating, but they point at a real bottleneck.
        payment_failures: failures.map((failure) => ({
          endpoint: failure.path || "/",
          error: failure.error,
          created_at: failure.createdAt.toISOString(),
        })),
        // The API's trust tier and what's left to reach the next one.
        trust: trustFor({
          reviews: domainReviews,
          verified: true,
          health: domainHealth(healthRows)?.status,
        }),
      }),
    }
  }

  // A merchant's account row, made the first time it's needed. Invite codes
  // are random, so a clash is rare; it just tries another.
  async function accountOf(email: string) {
    const existing = await deps.store.merchantAccount(email)
    if (existing) return existing
    for (let tries = 0; ; tries += 1) {
      try {
        return await deps.store.createMerchantAccount({ email, inviteCode: newInviteCode() })
      } catch (error) {
        if (tries >= 3) throw error
      }
    }
  }

  // Free endpoint seeds a merchant can use on a run now. Seeds held by `own`,
  // the run being set up, count as free again, since that run is repriced.
  async function freeSeeds(email: string, own?: SeedingRequest | null) {
    const rows = await deps.store.seedCredits(email)
    const held = own ? (rows.find((row) => row.id === runCreditId(own.id))?.endpoints ?? 0) : 0
    return { rows, available: seedBalance(rows) - held }
  }

  type Scan = Awaited<ReturnType<DiscoverEndpoints>>
  // A domain earns free seeds only with a paid endpoint that answers with
  // payment terms now, so a domain set up just to farm them doesn't. Prices
  // from a spec, or a scan from a few minutes ago, are checked against the
  // endpoints themselves.
  // A scan of the domain, or of its www. host when the bare domain lists
  // nothing: plenty of APIs claimed as a bare domain are served from www.
  async function scanSite(domain: string): Promise<Scan> {
    const found = await discover(domain)
    if (found.endpoints.length > 0 || siteOf(domain) !== domain) return found
    const www = await discover(`www.${domain}`).catch(() => null)
    return www && www.endpoints.length > 0 ? www : found
  }

  async function livePaid(scan: Scan | null) {
    const endpoints = scan?.endpoints ?? []
    if (
      endpoints.some(
        (endpoint) =>
          endpoint.price_source === "live" &&
          endpoint.price_usd !== null &&
          endpoint.price_usd <= SEED_MAX_PRICE_USD
      )
    ) {
      return true
    }
    for (const endpoint of endpoints.slice(0, 3)) {
      const terms = await deps.readTerms(endpoint.url).catch(() => null)
      const prices = (terms?.status === 402 ? terms.accepts : []).flatMap((accept) =>
        accept.amount && /^\d+$/.test(accept.amount) ? [priceUsd(accept.asset, BigInt(accept.amount))] : []
      )
      if (prices.some((price) => price !== null && price <= SEED_MAX_PRICE_USD)) return true
    }
    return false
  }

  // Gives the seeds a verified domain has earned its merchant: a first-run
  // welcome, and an invite's reward to both sides. Each email gets one
  // welcome and one invite; each site earns each of them once. Safe to call
  // again: every grant is written once.
  // `proven` skips the scan: endpoints of this domain just answered with
  // live prices of at most SEED_MAX_PRICE_USD.
  async function grantEarned(
    email: string,
    domain: string,
    scan?: Scan | null,
    proven = false
  ) {
    const welcome = deps.seeding?.welcomeSeeds ?? 0
    const [invite, rows] = await Promise.all([
      deps.store.inviteFor(email),
      deps.store.seedCredits(email),
    ])
    const welcomeDue = welcome > 0 && !rows.some((row) => row.reason === "welcome")
    const inviteDue = invite?.status === "pending"
    if (!welcomeDue && !inviteDue) return
    if (!proven) {
      const found = scan !== undefined ? scan : await scanSite(domain).catch(() => null)
      if (!(await livePaid(found))) return
    }
    const site = siteOf(domain)
    if (welcomeDue) {
      const added = await deps.store.addSeedCredit({
        id: `welcome:${site}`,
        email,
        endpoints: welcome,
        reason: "welcome",
        detail: domain,
      })
      if (added) await record(email, "seeds_welcome", domain, `${welcome} free endpoint seeds`)
    }
    if (inviteDue && invite) {
      const inviter = invite.inviterEmail
      const [inviterClaims, sent] = await Promise.all([
        deps.store.claimsFor({ email: inviter }),
        deps.store.invitesFrom(inviter),
      ])
      // An inviter's own site can't earn them seeds.
      if (inviterClaims.some((claim) => siteOf(claim.domain) === site)) return
      const rewarded = await deps.store.rewardInvite(email, site, now())
      if (!rewarded) return
      await deps.store.addSeedCredit({
        id: `invite:${email}:joined`,
        email,
        endpoints: INVITE_SEEDS,
        reason: "invite_joined",
        detail: domain,
      })
      const earned = sent.filter((row) => row.status === "rewarded").length < MAX_REWARDED_INVITES
      if (earned) {
        await deps.store.addSeedCredit({
          id: `invite:${email}:sent`,
          email: inviter,
          endpoints: INVITE_SEEDS,
          reason: "invite_sent",
          detail: domain,
        })
      }
      await record(email, "invite_rewarded", domain, earned ? `${inviter} +${INVITE_SEEDS}` : `${inviter} at the cap`)
      if (earned) {
        await deps
          .sendEmail?.(
            inviter,
            `You earned ${INVITE_SEEDS} free endpoint seeds`,
            [
              `A merchant you invited just verified ${domain} on 402reviews, so you both get ${INVITE_SEEDS} free endpoint seeds.`,
              "",
              "Each one covers an endpoint in a seeding run: the run fee and every call our agent makes. They're applied the next time you start a run.",
              "",
              "Start one: https://providers.402reviews.xyz/",
            ].join("\n")
          )
          .catch((error: Error) => console.error(`invite reward email failed: ${error.message}`))
      }
    }
  }

  app.post("/start", bodyLimit({ maxSize: 2048 }), async (c) => {
    const body = z
      .object({ email: Email })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: "Enter a valid email" }, 400)
    if (!deps.sendCode)
      return c.json({ error: "Sign-in email isn't set up" }, 503)
    if (limited(c, "start", 5)) {
      return c.json({ error: "Too many tries. Wait a minute." }, 429)
    }
    const { email } = body.data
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
      await deps.sendCode(email, code, "merchant")
    } catch (error) {
      console.error(`merchant code email failed: ${(error as Error).message}`)
      await deps.store.deleteCode(codeKey(email))
      return c.json({ error: "Could not send the email. Try again." }, 502)
    }
    return c.json({ sent: true, expires_in_seconds: CODE_TTL_MS / 1000 })
  })

  app.post("/verify", bodyLimit({ maxSize: 2048 }), async (c) => {
    const body = z
      .object({ email: Email, code: z.string().regex(/^\d{6}$/) })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: "Enter the 6-digit code" }, 400)
    if (limited(c, "verify", 10)) {
      return c.json({ error: "Too many tries. Wait a minute." }, 429)
    }
    const { email, code } = body.data
    const saved = await deps.store.getCode(codeKey(email))
    if (!saved || saved.expiresAt < now()) {
      return c.json({ error: "That code has expired. Ask for a new one." }, 401)
    }
    if (saved.attempts >= MAX_ATTEMPTS) {
      return c.json({ error: "Too many tries. Ask for a new code." }, 429)
    }
    if (
      !timingSafeEqual(
        Buffer.from(saved.codeHash),
        Buffer.from(codeHash(email, code))
      )
    ) {
      await deps.store.bumpCodeAttempts(codeKey(email))
      return c.json({ error: "That code is not right." }, 401)
    }
    await deps.store.deleteCode(codeKey(email))
    return c.json(await startSession(email, "email"))
  })

  async function startSession(email: string, method: "email" | "google") {
    await record(email, "signed_in", null, method)
    const token = `mrs_${randomBytes(32).toString("base64url")}`
    const expiresAt = new Date(now().getTime() + SESSION_MS)
    await deps.store.saveMerchantSession({
      tokenHash: hashKey(token),
      email,
      expiresAt,
    })
    return { token, email, expires_at: expiresAt.toISOString() }
  }

  // What the sign-in page can offer.
  app.get("/config", (c) =>
    c.json({ google_client_id: deps.google?.clientId ?? null })
  )

  // Finishes "Continue with Google": the site sends the code Google gave it,
  // and this swaps it for the account's verified email. The ID token comes
  // straight from Google's token endpoint over TLS, so its claims are read
  // as is and checked against this client.
  app.post("/google", bodyLimit({ maxSize: 4096 }), async (c) => {
    const google = deps.google
    if (!google) return c.json({ error: "Google sign-in isn't set up" }, 503)
    const body = z
      .object({
        code: z.string().min(1).max(2048),
        redirect_uri: z.url().max(300),
        code_verifier: z.string().min(43).max(128),
      })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success)
      return c.json({ error: "Google sign-in failed. Try again." }, 400)
    if (limited(c, "google", 10)) {
      return c.json({ error: "Too many tries. Wait a minute." }, 429)
    }
    const res = await (deps.fetch ?? fetch)(
      "https://oauth2.googleapis.com/token",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code: body.data.code,
          client_id: google.clientId,
          client_secret: google.clientSecret,
          redirect_uri: body.data.redirect_uri,
          code_verifier: body.data.code_verifier,
          grant_type: "authorization_code",
        }),
        signal: AbortSignal.timeout(10_000),
      }
    ).catch(() => null)
    const tokens = res?.ok
      ? ((await res.json().catch(() => null)) as { id_token?: string } | null)
      : null
    let claims: Record<string, unknown> | null = null
    try {
      const payload = tokens?.id_token?.split(".")[1]
      claims = payload
        ? JSON.parse(Buffer.from(payload, "base64url").toString("utf8"))
        : null
    } catch {}
    const email =
      typeof claims?.email === "string" ? claims.email.toLowerCase() : null
    const valid =
      claims &&
      email &&
      claims.aud === google.clientId &&
      (claims.iss === "https://accounts.google.com" ||
        claims.iss === "accounts.google.com") &&
      typeof claims.exp === "number" &&
      claims.exp * 1000 > now().getTime() &&
      claims.email_verified === true
    if (!valid)
      return c.json({ error: "Google sign-in failed. Try again." }, 401)
    return c.json(await startSession(email, "google"))
  })

  app.post("/logout", async (c) => {
    const token = /^Bearer (mrs_[\w-]{20,})$/.exec(
      c.req.header("authorization") ?? ""
    )?.[1]
    if (token) await deps.store.deleteMerchantSession(hashKey(token))
    return c.json({ signed_out: true })
  })

  app.get("/me", async (c) => {
    const email = await sessionEmail(c)
    if (!email) return c.json({ error: "Sign in again" }, 401)
    const [claims, keys, account, credits, invited, sent] = await Promise.all([
      deps.store.claimsFor({ email }),
      deps.store.providerKeys(email),
      accountOf(email),
      deps.store.seedCredits(email),
      deps.store.inviteFor(email),
      deps.store.invitesFrom(email),
    ])
    c.header("Cache-Control", "no-store")
    return c.json({
      email,
      claims: await Promise.all(claims.map(claimView)),
      provider_keys: keys.map(providerKeyView),
      tour_done: Boolean(account.tourDoneAt),
      // Free endpoint seeds left, after any a run being set up holds.
      free_seeds: seedBalance(credits),
      invite: {
        code: account.inviteCode,
        seeds_each: INVITE_SEEDS,
        max_rewarded: MAX_REWARDED_INVITES,
        // Never the invitee's email: just how far each one got.
        invites: sent.map((row) => ({
          status: row.status,
          domain: row.status === "rewarded" ? row.domain : null,
          created_at: row.createdAt.toISOString(),
          rewarded_at: iso(row.rewardedAt),
        })),
      },
      invited: invited ? { status: invited.status } : null,
      limits: {
        seed_max_price_usd: SEED_MAX_PRICE_USD,
        seed_max_endpoints: SEED_MAX_ENDPOINTS,
        seed_run_fee_usd: deps.seeding?.runFeeUsd ?? null,
        seed_calls_per_endpoint: SEED_CALLS_PER_ENDPOINT,
        seeding_open: Boolean(deps.seeding?.payTo),
      },
    })
  })

  // A new merchant arriving from an invite link. Only someone who hasn't
  // claimed a domain yet can take an invite, and only one.
  app.post("/invite/accept", bodyLimit({ maxSize: 1024 }), async (c) => {
    const email = await sessionEmail(c)
    if (!email) return c.json({ error: "Sign in again" }, 401)
    const body = z
      .object({ code: z.string().trim().toUpperCase().regex(INVITE_CODE) })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: "That invite link isn't valid." }, 400)
    if (limited(c, "invite", 10, email)) {
      return c.json({ error: "Too many tries. Wait a minute." }, 429)
    }
    const inviter = await deps.store.merchantAccountByCode(body.data.code)
    if (!inviter) return c.json({ error: "That invite link isn't valid." }, 404)
    if (inviter.email === email) {
      return c.json({ error: "That's your own invite link. Send it to another merchant." }, 400)
    }
    const already = await deps.store.inviteFor(email)
    if (already) {
      return already.inviterEmail === inviter.email
        ? c.json({ accepted: true, seeds_each: INVITE_SEEDS })
        : c.json({ error: "You've already joined from another invite." }, 409)
    }
    if ((await deps.store.claimsFor({ email })).length > 0) {
      return c.json({ error: "Invites are for merchants who haven't added an API yet." }, 409)
    }
    await deps.store.insertInvite({ inviteeEmail: email, inviterEmail: inviter.email })
    await record(email, "invite_accepted", null, inviter.email)
    return c.json({ accepted: true, seeds_each: INVITE_SEEDS }, 201)
  })

  // The dashboard tour, finished or skipped, so it doesn't show again.
  app.post("/tour", async (c) => {
    const email = await sessionEmail(c)
    if (!email) return c.json({ error: "Sign in again" }, 401)
    await accountOf(email)
    await deps.store.setTourDone(email, now())
    return c.json({ tour_done: true })
  })

  // Keys for the providers MCP. A key reads feedback on the merchant's
  // verified domains and nothing else; it is shown once, then only its prefix.
  app.post("/keys", async (c) => {
    const email = await sessionEmail(c)
    if (!email) return c.json({ error: "Sign in again" }, 401)
    if (limited(c, "keys", 10, email)) {
      return c.json({ error: "Too many tries. Wait a minute." }, 429)
    }
    const existing = (await deps.store.providerKeys(email)).filter(
      (key) => !key.name
    )
    if (existing.length >= MAX_PROVIDER_KEYS) {
      return c.json(
        { error: `You can have ${MAX_PROVIDER_KEYS} keys. Revoke one first.` },
        409
      )
    }
    const key = `mpk_${randomBytes(32).toString("base64url")}`
    const row = {
      id: randomUUID(),
      email,
      keyHash: hashKey(key),
      prefix: key.slice(0, 12),
      name: null,
    }
    await deps.store.insertProviderKey(row)
    await record(email, "key_created", null, row.prefix)
    const [saved] = (await deps.store.providerKeys(email)).filter(
      (k) => k.id === row.id
    )
    return c.json({ key, ...providerKeyView(saved) }, 201)
  })

  app.delete("/keys/:id", async (c) => {
    const email = await sessionEmail(c)
    if (!email) return c.json({ error: "Sign in again" }, 401)
    const revoked = await deps.store.revokeProviderKey(c.req.param("id"), email)
    if (!revoked) return c.json({ error: "No such key" }, 404)
    await record(email, "key_revoked")
    return c.json({ revoked: true })
  })

  // Signing in to the providers MCP from an app: the approval page shows the
  // app's name, then the signed-in merchant approves it.
  app.get("/oauth/client", async (c) => {
    const client = await clientFor(
      deps.store,
      c.req.query("client_id") ?? "",
      c.req.query("redirect_uri") ?? ""
    )
    if (!client) return c.json({ error: "Unknown app or redirect" }, 404)
    return c.json(client)
  })

  app.post("/oauth/approve", bodyLimit({ maxSize: 8192 }), async (c) => {
    const email = await sessionEmail(c)
    if (!email) return c.json({ error: "Sign in again" }, 401)
    if (limited(c, "oauth", 20, email)) {
      return c.json({ error: "Too many tries. Wait a minute." }, 429)
    }
    const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>
    const text = (value: unknown) => (typeof value === "string" ? value : "")
    try {
      const redirect = await approveGrant(
        deps.store,
        deps.baseUrl ?? "",
        {
          email,
          clientId: text(body.client_id),
          redirectUri: text(body.redirect_uri),
          codeChallenge: text(body.code_challenge),
          codeChallengeMethod: text(body.code_challenge_method) || "S256",
          state: text(body.state) || null,
          resource: text(body.resource) || null,
        },
        now()
      )
      const client = await deps.store.oauthClient(text(body.client_id))
      await record(email, "app_connected", null, client?.name ?? null)
      return c.json({ redirect })
    } catch (error) {
      if (error instanceof OauthError) {
        // Kept so a sign-in that fails for an app can be traced in admin.
        const client = await deps.store.oauthClient(text(body.client_id)).catch(() => null)
        const detail = `${client?.name ?? "unknown app"}: ${error.code}${
          error.code === "invalid_target" ? ` (${text(body.resource).slice(0, 200)})` : ""
        }`
        console.warn(`oauth approve refused for ${detail}`)
        await record(email, "app_refused", null, detail)
        return c.json({ error: error.message, code: error.code }, error.status)
      }
      throw error
    }
  })

  app.post("/claims", bodyLimit({ maxSize: 2048 }), async (c) => {
    const email = await sessionEmail(c)
    if (!email) return c.json({ error: "Sign in again" }, 401)
    const body = z
      .object({ domain: z.string().max(300) })
      .safeParse(await c.req.json().catch(() => null))
    const domain = body.success ? claimDomain(body.data.domain) : null
    if (!domain) {
      return c.json(
        { error: "Enter your API's domain, like api.example.com" },
        400
      )
    }
    const { mine, takenByOther } = await claimOf(email, domain)
    if (takenByOther) {
      return c.json(
        { error: `${domain} has already been claimed by its owner.` },
        409
      )
    }
    if (mine) return c.json(await claimView(mine))
    if (
      (await deps.store.claimsFor({ email })).length >= MAX_CLAIMS_PER_EMAIL
    ) {
      return c.json(
        { error: "That's the most domains one email can claim." },
        429
      )
    }
    const claim: MerchantClaim = {
      id: `mc_${randomUUID()}`,
      domain,
      email,
      code: randomBytes(12).toString("hex"),
      status: "pending",
      method: null,
      lastError: null,
      createdAt: now(),
      checkedAt: null,
      verifiedAt: null,
    }
    await deps.store.saveClaim(claim)
    await record(email, "claimed", claim.domain)
    return c.json(await claimView(claim), 201)
  })

  app.post("/claims/:domain/check", async (c) => {
    const email = await sessionEmail(c)
    if (!email) return c.json({ error: "Sign in again" }, 401)
    const domain = claimDomain(c.req.param("domain"))
    if (!domain) return c.json({ error: "Unknown domain" }, 400)
    const { mine, takenByOther } = await claimOf(email, domain)
    if (!mine) return c.json({ error: "Claim this domain first" }, 404)
    if (mine.status === "verified") return c.json(await claimView(mine))
    if (takenByOther) {
      return c.json(
        { error: `${domain} has already been claimed by its owner.` },
        409
      )
    }
    if (limited(c, "check", 6, email)) {
      return c.json({ error: "Checked a lot just now. Wait a minute." }, 429)
    }
    const result = await checkOwnership(domain, mine.code, {
      resolveTxt: deps.resolveTxt ?? dnsResolveTxt,
      fetcher: deps.fetch ?? fetch,
      assertPublic: deps.assertPublic ?? assertPublicHttps,
    })
    const updated: MerchantClaim = {
      ...mine,
      checkedAt: now(),
      ...("method" in result
        ? {
            status: "verified",
            method: result.method,
            verifiedAt: now(),
            lastError: null,
          }
        : { lastError: result.error }),
    }
    try {
      await deps.store.saveClaim(updated)
    } catch {
      return c.json(
        { error: `${domain} has already been claimed by its owner.` },
        409
      )
    }
    if (updated.status === "verified" && mine.status !== "verified") {
      await record(email, "verified", domain, updated.method)
      await grantEarned(email, domain).catch((error: Error) =>
        console.error(`seed grant failed: ${error.message}`)
      )
    }
    return c.json(await claimView(updated))
  })

  const Link = z
    .union([z.url({ protocol: /^https$/ }).max(300), z.literal("")])
    .optional()
  const Profile = z.object({
    name: z.string().trim().max(60).optional(),
    description: z.string().trim().max(280).optional(),
    docs_url: Link,
    spec_url: Link,
    pricing_url: Link,
    contact_email: z.union([z.email().max(254), z.literal("")]).optional(),
  })

  // A provider key (mpk_…) is what a merchant's connected agent holds. It can
  // ask for seeding, which costs nothing until paid, and nothing else here.
  async function keyEmail(c: Context) {
    const key = /^Bearer (mpk_[\w-]{20,})$/.exec(c.req.header("authorization") ?? "")?.[1]
    if (!key) return null
    return (await deps.store.providerKey(hashKey(key)))?.email ?? null
  }

  async function verifiedClaim(c: Context, allowKeys = false) {
    const email = (await sessionEmail(c)) ?? (allowKeys ? await keyEmail(c) : null)
    if (!email) return { error: c.json({ error: "Sign in again" }, 401) }
    const domain = claimDomain(c.req.param("domain") ?? "")
    const { mine } = domain ? await claimOf(email, domain) : { mine: null }
    if (!domain || mine?.status !== "verified") {
      return { error: c.json({ error: "Verify this domain first" }, 403) }
    }
    return { email, domain, claim: mine }
  }

  app.put(
    "/claims/:domain/profile",
    bodyLimit({ maxSize: 4096 }),
    async (c) => {
      const found = await verifiedClaim(c)
      if ("error" in found) return found.error
      const body = Profile.safeParse(await c.req.json().catch(() => null))
      if (!body.success) {
        return c.json(
          { error: "Check the fields: links must start with https://" },
          400
        )
      }
      const value = (text?: string) => (text ? text : null)
      const profile: MerchantProfile = {
        domain: found.domain,
        name: value(body.data.name),
        description: value(body.data.description),
        docsUrl: value(body.data.docs_url),
        specUrl: value(body.data.spec_url),
        pricingUrl: value(body.data.pricing_url),
        contactEmail: value(body.data.contact_email),
        updatedBy: found.email,
        updatedAt: now(),
      }
      await deps.store.saveMerchantProfile(profile)
      await record(found.email, "profile_saved", found.domain)
      return c.json(await claimView(found.claim))
    }
  )

  // An owner shows a review's payment was refunded: the chain must show the
  // full price going back to the wallet that paid. The review's words stay
  // as the agent wrote them; it stops counting as charged with no result.
  app.post("/claims/:domain/refunds", bodyLimit({ maxSize: 2048 }), async (c) => {
    const found = await verifiedClaim(c)
    if ("error" in found) return found.error
    const body = z
      .object({ review_id: z.string().trim().min(1).max(80), transaction: z.string().trim().max(80) })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) {
      return c.json({ error: 'Send {"review_id": "rev_...", "transaction": "0x..."}' }, 400)
    }
    if (limited(c, "refund", 10, found.email)) {
      return c.json({ error: "Too many tries. Wait a minute." }, 429)
    }
    const attached = await attachRefund(
      { store: deps.store, findRefund: deps.findRefund ?? chainRefunds() },
      {
        reviewId: body.data.review_id,
        transaction: body.data.transaction,
        addedBy: "provider",
        domain: found.domain,
      }
    )
    if (!attached.ok) return c.json({ error: attached.error }, attached.status)
    const refund = refundView(attached.review, attached.review.amended?.refund as NonNullable<NonNullable<typeof attached.review.amended>["refund"]>)
    await record(
      found.email,
      "refund_attached",
      found.domain,
      `${attached.review.path || "/"}${refund.amount_usd !== null ? ` · $${refund.amount_usd}` : ""}`
    )
    return c.json({ review_id: attached.review.id, refund }, 201)
  })

  // The paid endpoints a verified API publishes, for picking what to seed.
  // The owner removes an API from their account, verified or not. Its
  // reviews and public page stay; the Verified badge, their profile text,
  // seeding and weekly emails go with the claim. They can claim it again.
  app.delete("/claims/:domain", async (c) => {
    const email = await sessionEmail(c)
    if (!email) return c.json({ error: "Sign in again" }, 401)
    const domain = claimDomain(c.req.param("domain") ?? "")
    const { mine } = domain ? await claimOf(email, domain) : { mine: null }
    if (!domain || !mine) return c.json({ error: "That API isn't in your account." }, 404)
    if (mine.status === "verified") {
      const running = (await deps.store.seedingRequests({ domain })).some((request) =>
        ["queued", "running"].includes(request.status)
      )
      if (running)
        return c.json({ error: "A paid seeding run on this API hasn't finished. Remove it once the run is done." }, 409)
      await deps.store.deleteMerchantProfile(domain)
    }
    await deps.store.deleteClaim(mine.id)
    void record(email, "removed", domain, mine.status)
    return c.json({ removed: domain })
  })

  // The API's latest weekly head to head, for its Head to head tab.
  app.get("/claims/:domain/head-to-heads", async (c) => {
    const found = await verifiedClaim(c)
    if ("error" in found) return found.error
    c.header("Cache-Control", "no-store")
    return c.json(await headToHeadView(deps.store, found.domain, now()))
  })

  app.get("/claims/:domain/endpoints", async (c) => {
    const found = await verifiedClaim(c)
    if ("error" in found) return found.error
    if (limited(c, "endpoints", 10, found.email)) {
      return c.json({ error: "Too many tries. Wait a minute." }, 429)
    }
    const result = await scanSite(found.domain).catch(() => null)
    if (!result) {
      return c.json({ error: `Couldn't reach ${found.domain}. Try again.` }, 502)
    }
    // A domain whose endpoints weren't live at verification can earn its
    // seeds here, once they are.
    await grantEarned(found.email, found.domain, result).catch((error: Error) =>
      console.error(`seed grant failed: ${error.message}`)
    )
    const active =
      (await deps.store.seedingRequests({ domain: found.domain })).find((request) =>
        ACTIVE_SEEDING.includes(request.status)
      ) ?? null
    const { available } = await freeSeeds(
      found.email,
      active?.status === "awaiting_payment" ? active : null
    )
    return c.json({
      free_seeds: available,
      domain: found.domain,
      sources: result.sources,
      skipped_templated: result.skipped_templated,
      max_price_usd: SEED_MAX_PRICE_USD,
      max_endpoints: SEED_MAX_ENDPOINTS,
      run_fee_usd: deps.seeding?.runFeeUsd ?? null,
      calls_per_endpoint: SEED_CALLS_PER_ENDPOINT,
      seeding_open: Boolean(deps.seeding?.payTo),
      endpoints: result.endpoints.map((endpoint) => ({
        ...endpoint,
        problem:
          endpoint.price_usd === null
            ? "No price found"
            : endpoint.price_usd > SEED_MAX_PRICE_USD
              ? `Over $${SEED_MAX_PRICE_USD.toFixed(2)}`
              : null,
      })),
    })
  })

  app.post(
    "/claims/:domain/seeding",
    bodyLimit({ maxSize: 16_384 }),
    async (c) => {
      const found = await verifiedClaim(c, true)
      if ("error" in found) return found.error
      const body = z
        .object({
          endpoints: z
            .array(z.string().trim().min(1).max(500))
            .min(1)
            .max(SEED_MAX_ENDPOINTS),
          notes: z.string().trim().max(SEED_NOTES_MAX).optional(),
        })
        .safeParse((await c.req.json().catch(() => null)) ?? {})
      if (!body.success) {
        const notes = body.error.issues.some((issue) => issue.path[0] === "notes")
        return c.json(
          {
            error: notes
              ? `Keep notes to ${SEED_NOTES_MAX.toLocaleString("en-US")} characters`
              : `Pick 1 to ${SEED_MAX_ENDPOINTS} endpoints to seed`,
          },
          400
        )
      }
      // One request at a time per API. Until it's paid, sending again changes
      // which endpoints it covers and its price.
      const earlier = await deps.store.seedingRequests({ domain: found.domain })
      const active =
        earlier.find((request) => ACTIVE_SEEDING.includes(request.status)) ?? null
      if (active && (active.status === "queued" || active.status === "running")) {
        return c.json(
          {
            error:
              "A seeding run for this API is already paid for. You can ask for another once it's done.",
          },
          409
        )
      }
      // Requests from before paid seeding stay free and keep their status.
      const legacy = active?.status === "open"
      if (!legacy && !deps.seeding?.payTo) {
        return c.json(
          { error: "Paid seeding isn't open yet. Try again soon." },
          503
        )
      }
      if (limited(c, "seeding", 5, found.email)) {
        return c.json({ error: "Too many tries. Wait a minute." }, 429)
      }
      const urls = [...new Set(body.data.endpoints)]
      const checked = await Promise.all(
        urls.map(async (input) => {
          let url: string
          try {
            const located = locate(input)
            if (located.domain !== found.domain) {
              return {
                url: input,
                price_usd: null,
                problem: `Not on ${found.domain}`,
              }
            }
            url = located.url
          } catch {
            return { url: input, price_usd: null, problem: "Not a URL" }
          }
          const terms = await deps.readTerms(url).catch(() => null)
          if (!terms || terms.status !== 402 || terms.accepts.length === 0) {
            return {
              url,
              price_usd: null,
              problem: `Didn't answer with payment terms${terms?.status ? ` (HTTP ${terms.status})` : ""}`,
            }
          }
          const prices = terms.accepts.flatMap((accept) =>
            accept.amount && /^\d+$/.test(accept.amount)
              ? [priceUsd(accept.asset, BigInt(accept.amount))].filter(
                  (price): price is number => price !== null
                )
              : []
          )
          if (prices.length === 0) {
            return {
              url,
              price_usd: null,
              problem: "No dollar price in its payment terms",
            }
          }
          const price = Math.min(...prices)
          return price > SEED_MAX_PRICE_USD
            ? {
                url,
                price_usd: price,
                problem: `Costs $${price} a call. Seeding covers up to $${SEED_MAX_PRICE_USD} a call.`,
              }
            : { url, price_usd: price, problem: null }
        })
      )
      if (checked.some((endpoint) => endpoint.problem)) {
        return c.json(
          { error: "Some endpoints can't be seeded", endpoints: checked },
          400
        )
      }
      const priced = checked.map((endpoint) => ({
        url: endpoint.url,
        priceUsd: endpoint.price_usd as number,
      }))
      // Free endpoint seeds cover whole endpoints, the priciest first. The
      // quote is what's left; with nothing left, the run starts now.
      const id = active?.id ?? `sr_${randomUUID()}`
      // These endpoints just answered with live prices, which proves the API
      // is live even when a scan of the domain finds none, so seeds it has
      // earned apply to this run.
      if (!legacy) {
        await grantEarned(found.email, found.domain, null, true).catch((error: Error) =>
          console.error(`seed grant failed: ${error.message}`)
        )
      }
      const seeds = legacy ? null : await freeSeeds(found.email, active)
      const endpoints: SeedingRequest["endpoints"] = seeds ? applySeeds(priced, seeds.available) : priced
      const free = endpoints.filter((endpoint) => endpoint.free).length
      const quote = legacy
        ? null
        : quoteUsd(
            endpoints.filter((endpoint) => !endpoint.free),
            deps.seeding?.runFeeUsd ?? 0
          )
      const credit = (n: number) => ({
        id: runCreditId(id),
        email: found.email,
        endpoints: n,
        reason: "run",
        detail: found.domain,
      })
      const held = seeds?.rows.find((row) => row.id === runCreditId(id))?.endpoints ?? 0
      // The seeds are taken before the run is saved, and put back if it isn't.
      if (seeds) await deps.store.setSeedCredit(credit(-free))
      const putBack = () => (seeds ? deps.store.setSeedCredit(credit(held)) : Promise.resolve())
      const started =
        quote === 0
          ? { status: "queued", paidAt: now(), paymentReference: `free:${id}`, priceUsd: 0 }
          : null
      const listed = endpoints.map(
        (e) => `- ${e.url} ($${e.priceUsd} a call)${e.free ? " · free seed" : ""}`
      )
      if (active) {
        const notes = body.data.notes || active.notes
        const updated = started
          ? await deps.store.changeSeedingRequest(
              active.id,
              { endpoints, notes, ...started },
              ["awaiting_payment"]
            )
          : await deps.store.updateSeedingRequest(active.id, {
              endpoints,
              notes,
              ...(!legacy && { priceUsd: quote }),
            })
        if (!updated) {
          await putBack()
          return c.json({ error: "This request was just paid or handled. Refresh the page." }, 409)
        }
        if (started) {
          await startedFree(updated)
          return c.json(view(updated))
        }
        await record(
          found.email,
          "seeding_updated",
          found.domain,
          `${endpoints.length} endpoint${endpoints.length === 1 ? "" : "s"}`
        )
        if (legacy) {
          await deps
            .notify?.(
              `Seeding request updated: ${found.domain}`,
              [
                `${found.email} changed the endpoints to seed on ${found.domain}.`,
                "",
                ...listed,
                "",
                `Total: $${endpoints.reduce((sum, e) => sum + e.priceUsd, 0).toFixed(3)}`,
                ...(updated.notes ? ["", `Notes: ${updated.notes}`] : []),
              ].join("\n")
            )
            .catch((error: Error) =>
              console.error(`seeding notice failed: ${error.message}`)
            )
        }
        return c.json(view(updated))
      }
      const request: SeedingRequest = {
        id,
        domain: found.domain,
        email: found.email,
        endpoints,
        notes: body.data.notes || null,
        status: "awaiting_payment",
        priceUsd: quote,
        payTo: deps.seeding?.payTo ?? null,
        payerWallet: null,
        paymentReference: null,
        paymentTransaction: null,
        paidAt: null,
        sessionId: null,
        startedAt: null,
        finishedAt: null,
        costUsd: null,
        error: null,
        createdAt: now(),
        updatedAt: now(),
        ...started,
      }
      try {
        await deps.store.insertSeedingRequest(request)
      } catch (error) {
        await putBack()
        throw error
      }
      if (started) {
        await startedFree(request)
        return c.json(view(request), 201)
      }
      await record(
        found.email,
        "seeding_quoted",
        found.domain,
        `${endpoints.length} endpoint${endpoints.length === 1 ? "" : "s"} · $${quote}${free ? ` · ${free} free` : ""}`
      )
      return c.json(view(request), 201)
    }
  )

  // A run free endpoint seeds paid for in full, queued as it was saved.
  async function startedFree(request: SeedingRequest) {
    const n = request.endpoints.length
    const seeds = `${n} free endpoint seed${n === 1 ? "" : "s"}`
    const listed = request.endpoints.map((e) => `- ${e.url} ($${e.priceUsd} a call)`)
    await record(request.email, "seeding_free", request.domain, seeds)
    await Promise.all([
      deps
        .notify?.(
          `Free seeding run: ${request.domain}`,
          [
            `${request.email} started a free run on ${request.domain} with ${seeds}. It's in the queue.`,
            "",
            ...listed,
            ...(request.notes ? ["", `Notes: ${request.notes}`] : []),
          ].join("\n")
        )
        .catch((error: Error) => console.error(`seeding notice failed: ${error.message}`)),
      deps
        .sendEmail?.(
          request.email,
          `Your free seeding run for ${request.domain} is in the queue`,
          [
            `Your free endpoint seeds covered this run on ${request.domain}: the run fee and every call.`,
            "",
            'Our seeding agent will pay for real calls to each endpoint, check what comes back, and publish an honest review of each one, labelled "seeded by 402reviews". We\'ll email you when the reviews are up.',
            "",
            "We publish whatever we find, good or bad. Results aren't guaranteed.",
            "",
            ...listed,
            "",
            `Your API's page: https://402reviews.xyz/s/${request.domain}`,
          ].join("\n")
        )
        .catch((error: Error) => console.error(`seeding confirmation failed: ${error.message}`)),
    ])
  }

  // Queues a request once a payment for it is found, whichever way it came:
  // a transfer the provider confirms, an x402 payment, or a Daimo checkout.
  // A payment's reference is unique, so it can pay for one run only. Returns
  // null when that payment already paid for another run.
  async function markPaid(request: SeedingRequest, payment: SeedingPayment, how: string) {
    let paid: SeedingRequest | null
    try {
      paid = await deps.store.changeSeedingRequest(
        request.id,
        {
          status: "queued",
          payerWallet: payment.wallet,
          paymentReference: payment.reference,
          paymentTransaction: payment.transaction,
          paidAt: payment.paidAt,
        },
        ["awaiting_payment"]
      )
    } catch (error) {
      const code =
        (error as { code?: string }).code ??
        (error as { cause?: { code?: string } }).cause?.code
      if (code === "23505") return null
      throw error
    }
    if (!paid) return (await deps.store.seedingRequest(request.id)) ?? request
    await record(
      paid.email,
      "seeding_paid",
      paid.domain,
      `$${paid.priceUsd} · ${how} · ${paid.paymentTransaction}`
    )
    const listed = paid.endpoints.map((e) => `- ${e.url} ($${e.priceUsd} a call)`)
    await Promise.all([
      deps
        .notify?.(
          `Seeding paid: ${paid.domain}`,
          [
            `${paid.email} paid $${paid.priceUsd} (${how}) to seed ${paid.domain}. It's in the queue.`,
            "",
            ...listed,
            ...(paid.notes ? ["", `Notes: ${paid.notes}`] : []),
            "",
            `Payment: https://basescan.org/tx/${paid.paymentTransaction}`,
          ].join("\n")
        )
        .catch((error: Error) =>
          console.error(`seeding notice failed: ${error.message}`)
        ),
      deps
        .sendEmail?.(
          paid.email,
          `Your seeding run for ${paid.domain} is in the queue`,
          [
            `Thanks, we got your payment of ${paid.priceUsd?.toFixed(2)} USDC for seeding ${paid.domain}.`,
            "",
            "Our seeding agent will pay for real calls to each endpoint, check what comes back, and publish an honest review of each one, labelled \"seeded by 402reviews\". We'll email you when the reviews are up.",
            "",
            RUN_NOT_RESULT,
            "",
            ...listed,
            "",
            `Your API's page: https://402reviews.xyz/s/${paid.domain}`,
          ].join("\n")
        )
        .catch((error: Error) =>
          console.error(`seeding confirmation failed: ${error.message}`)
        ),
    ])
    return paid
  }

  // The request an id names, on the caller's verified domain.
  async function ownRequest(c: Context, domain: string) {
    const request = await deps.store.seedingRequest(c.req.param("id") ?? "")
    return request && request.domain === domain ? request : null
  }

  // The provider confirms they paid a quote. The payment is read on chain:
  // USDC on Base from their wallet to our seeding address, at least the
  // quoted amount, made after the quote, and never used for another run.
  app.post(
    "/claims/:domain/seeding/:id/pay",
    bodyLimit({ maxSize: 2048 }),
    async (c) => {
      const found = await verifiedClaim(c)
      if ("error" in found) return found.error
      const body = z
        .object({
          wallet: z.string().trim().regex(/^0x[0-9a-fA-F]{40}$/),
          transaction: z
            .string()
            .trim()
            .regex(/^0x[0-9a-fA-F]{64}$/)
            .optional()
            .or(z.literal("").transform(() => undefined)),
        })
        .safeParse(await c.req.json().catch(() => null))
      if (!body.success) {
        return c.json(
          {
            error:
              "Send the wallet you paid from (0x…), and the transaction hash if you have it.",
          },
          400
        )
      }
      const request = await ownRequest(c, found.domain)
      if (!request) {
        return c.json({ error: "No such seeding request for this API." }, 404)
      }
      if (request.status !== "awaiting_payment") {
        return c.json(view(request))
      }
      if (!deps.findPayments) {
        return c.json({ error: "Paid seeding isn't open yet. Try again soon." }, 503)
      }
      if (limited(c, "seeding-pay", 30, found.email)) {
        return c.json({ error: "Too many tries. Wait a minute." }, 429)
      }
      let payments
      try {
        payments = await coveringPayments(
          deps.findPayments,
          request,
          body.data.wallet,
          body.data.transaction
        )
      } catch (error) {
        if (error instanceof ChainUnavailableError) {
          return c.json(
            { error: "Couldn't reach Base to check the payment. Try again in a minute." },
            503
          )
        }
        throw error
      }
      for (const payment of payments) {
        const paid = await markPaid(
          request,
          { ...payment, wallet: body.data.wallet.toLowerCase() },
          "transfer"
        )
        if (paid) return c.json(view(paid))
      }
      return c.json(
        {
          error: `No unused payment of at least ${request.priceUsd?.toFixed(2)} USDC on Base from ${body.data.wallet} to ${request.payTo} since you started this request. If you just sent it, wait a minute and check again.`,
        },
        402
      )
    }
  )

  // Pays a run with x402, for agents: GET or POST it with an x402 wallet. The
  // first answer is 402 with the exact price; the paid retry settles through
  // the facilitator and queues the run. No sign-in: the link only pays.
  app.on(["GET", "POST"], "/seeding/:id/x402", async (c) => {
    const request = await deps.store.seedingRequest(c.req.param("id"))
    if (!request) return c.json({ error: "No such seeding request." }, 404)
    if (request.status !== "awaiting_payment") {
      return c.json({
        paid: true,
        message: "This run is already paid for.",
        request: view(request),
      })
    }
    if (!deps.x402 || !request.payTo || request.priceUsd === null) {
      return c.json({ error: "Paying with x402 isn't open yet." }, 503)
    }
    if (limited(c, "seeding-x402", 30)) {
      return c.json({ error: "Too many tries. Wait a minute." }, 429)
    }
    const header = c.req.header("payment-signature") ?? c.req.header("x-payment")
    let result
    try {
      result = await deps.x402.pay(
        request,
        `${deps.baseUrl ?? ""}/v1/merchant/seeding/${request.id}/x402`,
        header
      )
    } catch (error) {
      console.error(`seeding x402 failed: ${(error as Error).message}`)
      return c.json({ error: "Couldn't reach the payment facilitator. Try again in a minute." }, 503)
    }
    if (!("paid" in result)) {
      for (const [name, value] of Object.entries(result.headers)) c.header(name, value)
      return c.json(result.body, result.status as 402)
    }
    const paid = await markPaid(request, result.paid, "x402")
    for (const [name, value] of Object.entries(result.headers)) c.header(name, value)
    if (!paid) {
      // Settled, but the run was already paid another way. Never silent.
      await deps
        .notify?.(
          `Seeding paid twice: ${request.domain}`,
          `An x402 payment for ${request.id} settled after the run was already paid. Refund it: https://basescan.org/tx/${result.paid.transaction}`
        )
        .catch(() => {})
      return c.json({ paid: true, message: "Paid, but this run was already paid for. We'll refund it.", request: view(request) })
    }
    return c.json({
      paid: true,
      message: "Paid. The run is in the queue, and the reviews go up when it finishes.",
      request: view(paid),
    })
  })

  // Starts a Daimo checkout for a request: any wallet, chain, token or
  // exchange balance, delivered as USDC on Base to our payout address.
  app.post("/claims/:domain/seeding/:id/daimo", async (c) => {
    const found = await verifiedClaim(c)
    if ("error" in found) return found.error
    if (!deps.daimo) return c.json({ error: "Card and exchange checkout isn't open yet." }, 503)
    const request = await ownRequest(c, found.domain)
    if (!request) return c.json({ error: "No such seeding request for this API." }, 404)
    if (request.status !== "awaiting_payment" || !request.payTo || request.priceUsd === null) {
      return c.json(view(request))
    }
    if (limited(c, "seeding-daimo", 10, found.email)) {
      return c.json({ error: "Too many tries. Wait a minute." }, 429)
    }
    try {
      const session = await deps.daimo.createSession(request)
      return c.json({ session_id: session.sessionId, client_secret: session.clientSecret })
    } catch (error) {
      console.error(`daimo session failed: ${(error as Error).message}`)
      return c.json({ error: "Couldn't start the checkout. Try another way to pay." }, 502)
    }
  })

  // Reads a Daimo checkout back from Daimo and, once it has paid this
  // request, queues the run. The page asks while the checkout is open.
  app.post(
    "/claims/:domain/seeding/:id/daimo/check",
    bodyLimit({ maxSize: 1024 }),
    async (c) => {
      const found = await verifiedClaim(c)
      if ("error" in found) return found.error
      if (!deps.daimo) return c.json({ error: "Card and exchange checkout isn't open yet." }, 503)
      const request = await ownRequest(c, found.domain)
      if (!request) return c.json({ error: "No such seeding request for this API." }, 404)
      if (request.status !== "awaiting_payment") return c.json(view(request))
      const body = z
        .object({ session_id: z.string().trim().min(8).max(100) })
        .safeParse(await c.req.json().catch(() => null))
      if (!body.success) return c.json({ error: "Send the checkout's session_id." }, 400)
      if (limited(c, "seeding-daimo-check", 60, found.email)) {
        return c.json({ error: "Too many tries. Wait a minute." }, 429)
      }
      let session
      try {
        session = await deps.daimo.session(body.data.session_id)
      } catch {
        return c.json({ error: "Couldn't reach the checkout. Try again in a moment." }, 503)
      }
      const payment = daimoPayment(session, request, now())
      if ("problem" in payment) return c.json({ error: payment.problem }, 402)
      const paid = await markPaid(request, payment, "daimo")
      if (!paid) return c.json({ error: "That payment already paid for another run." }, 409)
      return c.json(view(paid))
    }
  )

  // Daimo tells us when a checkout succeeds, so a run starts even if the
  // provider closed the page. Signed with the webhook's secret.
  app.post("/daimo/webhook", bodyLimit({ maxSize: 64 * 1024 }), async (c) => {
    const secret = deps.daimoWebhookSecret
    if (!secret || !deps.daimo) return c.json({ error: "Not set up" }, 404)
    const raw = await c.req.text()
    if (!daimoSignatureValid(c.req.header("daimo-signature"), raw, secret, now())) {
      return c.json({ error: "Bad signature" }, 401)
    }
    const event = JSON.parse(raw) as { type?: string; data?: { session?: { sessionId?: string; metadata?: Record<string, string> } } }
    const id = event.data?.session?.metadata?.seedingRequestId
    const sessionId = event.data?.session?.sessionId
    if (event.type !== "session.succeeded" || !id || !sessionId) return c.json({ ok: true })
    const request = await deps.store.seedingRequest(id)
    if (!request || request.status !== "awaiting_payment") return c.json({ ok: true })
    // Read the session back with our key rather than trusting the body.
    const session = await deps.daimo.session(sessionId)
    const payment = daimoPayment(session, request, now())
    if (!("problem" in payment)) await markPaid(request, payment, "daimo")
    return c.json({ ok: true })
  })

  return app
}
