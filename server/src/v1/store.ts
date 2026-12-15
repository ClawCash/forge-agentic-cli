import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm"
import { drizzle } from "drizzle-orm/postgres-js"
import { migrate } from "drizzle-orm/postgres-js/migrator"
import postgres from "postgres"
import {
  adminSessions,
  apiKeys,
  apiReviews,
  authCodes,
  endpointHealth,
  headToHeads,
  merchantAccounts,
  merchantClaims,
  merchantEvents,
  merchantInvites,
  merchantProfiles,
  merchantSessions,
  oauthClients,
  oauthCodes,
  paymentFailures,
  pendingReviews,
  providerKeys,
  reviewRefunds,
  reviewUpdates,
  seedCredits,
  seedingCalls,
  seedingRequests,
  seedingResults,
  serviceProfiles,
  usageEvents,
  usedProofs,
  users,
  weeklyEmailPrefs,
  weeklyEmails,
} from "../db/schema.ts"

export type ServiceProfile = typeof serviceProfiles.$inferSelect
export type PendingReview = typeof pendingReviews.$inferSelect
export type EndpointHealth = typeof endpointHealth.$inferSelect
export type PaymentFailure = typeof paymentFailures.$inferSelect
type ApiReviewRow = typeof apiReviews.$inferSelect
export type NewApiReview = Omit<ApiReviewRow, "createdAt">
export type ReviewUpdate = typeof reviewUpdates.$inferSelect
export type ReviewRefund = typeof reviewRefunds.$inferSelect

// The fields a reviewer may change later.
export const AMENDABLE = [
  "result",
  "listing",
  "satisfaction",
  "problems",
  "payAgain",
  "delivered",
  "note",
  "noteStatus",
] as const
export type AmendableFields = Pick<ApiReviewRow, (typeof AMENDABLE)[number]>

// A review as it stands now. When it was updated or refunded, `amended` keeps
// the fields as first filed, which the public fingerprint covers.
export type ApiReview = ApiReviewRow & {
  amended?: {
    original: AmendableFields
    updatedAt: Date | null
    updates: number
    refund: ReviewRefund | null
  }
}

// Latest update wins, field by field. A verified refund means the API didn't
// keep the money, so "charged with no result" no longer applies.
export function applyAmendments(
  rows: ApiReview[],
  updates: ReviewUpdate[],
  refunds: ReviewRefund[]
): ApiReview[] {
  if (updates.length === 0 && refunds.length === 0) return rows
  const updatesOf = new Map<string, ReviewUpdate[]>()
  for (const update of [...updates].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime()
  )) {
    updatesOf.set(update.reviewId, [...(updatesOf.get(update.reviewId) ?? []), update])
  }
  const refundOf = new Map(refunds.map((refund) => [refund.reviewId, refund]))
  return rows.map((row) => {
    const mine = updatesOf.get(row.id) ?? []
    const refund = refundOf.get(row.id) ?? null
    if (mine.length === 0 && !refund) return row
    const original = Object.fromEntries(
      AMENDABLE.map((field) => [field, row[field]])
    ) as AmendableFields
    const current: ApiReview = { ...row }
    for (const update of mine) {
      if (update.result) current.result = update.result
      if (update.listing) current.listing = update.listing
      if (update.satisfaction) current.satisfaction = update.satisfaction
      if (update.problems) current.problems = update.problems
      if (update.payAgain) current.payAgain = update.payAgain
      if (update.delivered) current.delivered = update.delivered
      if (update.note !== null && update.noteStatus) {
        current.note = update.note
        current.noteStatus = update.noteStatus
      }
    }
    if (refund) {
      current.problems = current.problems.filter((p) => p !== "paid_no_result")
    }
    current.amended = {
      original,
      updatedAt: mine.at(-1)?.createdAt ?? null,
      updates: mine.length,
      refund,
    }
    return current
  })
}

export class RefundAlreadyUsedError extends Error {
  constructor() {
    super("This refund is already attached to a review")
  }
}
export type ApiUser = typeof users.$inferSelect
export type AuthCode = typeof authCodes.$inferSelect
export type UsageEvent = Omit<typeof usageEvents.$inferSelect, "createdAt">
export type AdminSession = typeof adminSessions.$inferSelect
export type MerchantSession = typeof merchantSessions.$inferSelect
export type MerchantClaim = typeof merchantClaims.$inferSelect
export type MerchantProfile = typeof merchantProfiles.$inferSelect
export type MerchantAccount = typeof merchantAccounts.$inferSelect
export type MerchantInvite = typeof merchantInvites.$inferSelect
export type SeedCredit = typeof seedCredits.$inferSelect
export type SeedingRequest = typeof seedingRequests.$inferSelect
export type SeedingCall = typeof seedingCalls.$inferSelect
export type SeedingResult = typeof seedingResults.$inferSelect
export type ProviderKey = typeof providerKeys.$inferSelect
export type MerchantEvent = typeof merchantEvents.$inferSelect
export type OauthClient = typeof oauthClients.$inferSelect
export type OauthCode = typeof oauthCodes.$inferSelect
export type HeadToHeadTry = typeof headToHeads.$inferSelect
export type WeeklyEmailPref = typeof weeklyEmailPrefs.$inferSelect
export type WeeklyEmailSend = typeof weeklyEmails.$inferSelect
// Public totals for the site. `checks` counts agents looking APIs up before
// paying (check, search and brief calls), never request content.
export interface SiteStats {
  reviews: number
  apisReviewed: number
  buyers: number
  paidUsd: number
  checks: number
  apisTracked: number
}

// Requests per UTC day ("YYYY-MM-DD"), account and kind.
export interface UsageDay {
  day: string
  userId: string | null
  kind: string
  requests: number
}
export interface UsageUser {
  userId: string
  lastAt: Date
  requests: number
}
export interface UsageClient {
  client: string | null
  requests: number
}

export class PaymentAlreadyReviewedError extends Error {
  constructor() {
    super("This payment already backs a review")
  }
}

export interface ApiReviewStore {
  insert(review: NewApiReview): Promise<ApiReview>
  getReview(id: string): Promise<ApiReview | null>
  insertReviewUpdate(update: ReviewUpdate): Promise<void>
  // Throws RefundAlreadyUsedError when the review or the refund is taken.
  insertReviewRefund(refund: Omit<ReviewRefund, "createdAt">): Promise<ReviewRefund>
  // Updates and refunds for these reviews, so lists can show them as they stand.
  amendmentsFor(ids: string[]): Promise<{ updates: ReviewUpdate[]; refunds: ReviewRefund[] }>
  listByDomains(domains: string[]): Promise<ApiReview[]>
  listBySubdomains(domains: string[]): Promise<ApiReview[]>
  listByTask(task: string): Promise<ApiReview[]>
  usedReferences(references: string[]): Promise<Set<string>>
  // Records a proof as spent. False if it had already been used.
  useProof(key: string, expiresAt: Date): Promise<boolean>
  listRecent(limit: number): Promise<ApiReview[]>

  getCode(email: string): Promise<AuthCode | null>
  saveCode(code: AuthCode): Promise<void>
  bumpCodeAttempts(email: string): Promise<void>
  deleteCode(email: string): Promise<void>
  upsertUser(user: { id: string; email: string }): Promise<ApiUser>
  insertKey(keyHash: string, userId: string): Promise<void>
  deleteKey(keyHash: string): Promise<void>
  userForKey(keyHash: string): Promise<ApiUser | null>
  setAutoReview(userId: string, enabled: boolean): Promise<ApiUser>
  recordUsage(event: UsageEvent): Promise<void>
  listUsage(): Promise<UsageEvent[]>
  // For the admin dashboard.
  listUsers(): Promise<ApiUser[]>
  usageByDay(since: Date): Promise<UsageDay[]>
  usageByUser(): Promise<UsageUser[]>
  usageClients(since: Date, limit: number): Promise<UsageClient[]>
  saveAdminSession(session: Omit<AdminSession, "createdAt">): Promise<void>
  adminSession(tokenHash: string): Promise<AdminSession | null>
  deleteAdminSession(tokenHash: string): Promise<void>
  // Merchants: sign-in, domain claims, profiles and seeding requests.
  saveMerchantSession(
    session: Omit<MerchantSession, "createdAt">
  ): Promise<void>
  merchantSession(tokenHash: string): Promise<MerchantSession | null>
  deleteMerchantSession(tokenHash: string): Promise<void>
  // Keys for the providers MCP. Lookups skip revoked keys.
  insertProviderKey(
    key: Omit<ProviderKey, "createdAt" | "lastUsedAt" | "revokedAt">
  ): Promise<void>
  providerKey(keyHash: string): Promise<ProviderKey | null>
  providerKeys(email: string): Promise<ProviderKey[]>
  revokeProviderKey(id: string, email: string): Promise<boolean>
  touchProviderKey(id: string): Promise<void>
  // Apps that sign providers in to the providers MCP, and the one-time codes
  // they trade for a key. useOauthCode marks the code used and returns it
  // only if it was unused and unexpired.
  // What merchants did, newest first, for the admin dashboard.
  recordMerchantEvent(event: Omit<MerchantEvent, "createdAt">): Promise<void>
  merchantEvents(limit: number): Promise<MerchantEvent[]>
  // Weekly head-to-head picks. Saving a try a week already has does nothing.
  saveHeadToHead(row: Omit<HeadToHeadTry, "createdAt">): Promise<void>
  headToHeads(filter: { weeks: string[]; task?: string }): Promise<HeadToHeadTry[]>
  // Weekly email settings. ensureWeeklyEmailPref keeps an existing row's token.
  weeklyEmailPrefs(emails: string[]): Promise<WeeklyEmailPref[]>
  ensureWeeklyEmailPref(email: string, token: string): Promise<WeeklyEmailPref>
  weeklyEmailPrefByToken(token: string): Promise<WeeklyEmailPref | null>
  setWeeklyEmailsOff(token: string, offAt: Date | null): Promise<WeeklyEmailPref | null>
  // Weekly sends. startWeeklyEmail is false when that email was already sent
  // or is being sent; dropWeeklyEmail undoes a start whose send failed.
  startWeeklyEmail(row: Pick<WeeklyEmailSend, "id" | "week" | "domain" | "email">): Promise<boolean>
  finishWeeklyEmail(id: string, sent: { kind: string; subject: string; sentAt: Date }): Promise<void>
  dropWeeklyEmail(id: string): Promise<void>
  weeklyEmailSends(week: string): Promise<WeeklyEmailSend[]>
  saveOauthClient(client: Omit<OauthClient, "createdAt">): Promise<void>
  oauthClient(id: string): Promise<OauthClient | null>
  saveOauthCode(code: Omit<OauthCode, "usedAt">): Promise<void>
  useOauthCode(codeHash: string): Promise<OauthCode | null>
  claimsFor(filter: {
    email?: string
    domain?: string
  }): Promise<MerchantClaim[]>
  saveClaim(claim: MerchantClaim): Promise<void>
  merchantProfiles(domains: string[]): Promise<Map<string, MerchantProfile>>
  saveMerchantProfile(profile: MerchantProfile): Promise<void>
  // An owner removing an API from their account: the claim, and the words
  // they wrote for its page. Its reviews stay.
  deleteClaim(id: string): Promise<void>
  deleteMerchantProfile(domain: string): Promise<void>
  // A merchant's invite code and tour flag. createMerchantAccount keeps an
  // existing row and returns it.
  merchantAccount(email: string): Promise<MerchantAccount | null>
  merchantAccountByCode(code: string): Promise<MerchantAccount | null>
  createMerchantAccount(
    account: Pick<MerchantAccount, "email" | "inviteCode">
  ): Promise<MerchantAccount>
  setTourDone(email: string, at: Date): Promise<void>
  // Invites: false when the invitee already has one. rewardInvite moves a
  // pending invite to rewarded for a domain, and returns null when it wasn't
  // pending or that domain already earned a reward.
  insertInvite(
    invite: Pick<MerchantInvite, "inviteeEmail" | "inviterEmail">
  ): Promise<boolean>
  inviteFor(inviteeEmail: string): Promise<MerchantInvite | null>
  invitesFrom(inviterEmail: string): Promise<MerchantInvite[]>
  rewardInvite(
    inviteeEmail: string,
    domain: string,
    at: Date
  ): Promise<MerchantInvite | null>
  // The free endpoint seed ledger. addSeedCredit writes a row once and says
  // whether it did; setSeedCredit replaces a row's amount, and a zero
  // removes it.
  seedCredits(email: string): Promise<SeedCredit[]>
  seedCredit(id: string): Promise<SeedCredit | null>
  addSeedCredit(credit: Omit<SeedCredit, "createdAt">): Promise<boolean>
  setSeedCredit(credit: Omit<SeedCredit, "createdAt">): Promise<void>
  insertSeedingRequest(request: SeedingRequest): Promise<void>
  seedingRequests(filter?: {
    email?: string
    domain?: string
    status?: string
  }): Promise<SeedingRequest[]>
  seedingRequest(id: string): Promise<SeedingRequest | null>
  setSeedingStatus(id: string, status: string): Promise<SeedingRequest | null>
  // A provider changing which endpoints an unpaid request covers.
  updateSeedingRequest(
    id: string,
    change: Partial<Pick<SeedingRequest, "endpoints" | "notes" | "priceUsd">>
  ): Promise<SeedingRequest | null>
  // Changes a request only while its status is one of `from`, so two writers
  // can't both move it. Returns null when it had already moved on.
  changeSeedingRequest(
    id: string,
    change: Partial<Omit<SeedingRequest, "id" | "createdAt">>,
    from: string[]
  ): Promise<SeedingRequest | null>
  // Takes the oldest paid request off the queue and marks it running.
  claimNextSeeding(now: Date): Promise<SeedingRequest | null>
  insertSeedingCall(call: Omit<SeedingCall, "createdAt">): Promise<void>
  seedingCalls(requestId: string): Promise<SeedingCall[]>
  // What the seeding wallet paid for calls since a time, in dollars.
  seedingSpendSince(since: Date): Promise<number>
  // One result per endpoint and run; saving again replaces it.
  saveSeedingResult(result: Omit<SeedingResult, "createdAt">): Promise<void>
  seedingResults(requestIds: string[]): Promise<SeedingResult[]>
  // Clears a request's results except its reviews, so a retry runs the rest.
  dropUnreviewedResults(requestId: string): Promise<void>
  getProfiles(domains: string[]): Promise<Map<string, ServiceProfile>>
  saveProfile(profile: ServiceProfile): Promise<void>
  savePending(pending: PendingReview): Promise<void>
  getPending(id: string): Promise<PendingReview | null>
  deletePending(id: string): Promise<void>
  saveHealth(health: EndpointHealth): Promise<void>
  getHealth(urls: string[]): Promise<Map<string, EndpointHealth>>
  listHealthByDomains(domains: string[]): Promise<EndpointHealth[]>
  listHealthDomains(): Promise<string[]>
  stats(): Promise<SiteStats>
  insertPaymentFailure(
    report: Omit<PaymentFailure, "createdAt">
  ): Promise<PaymentFailure>
  listPaymentFailures(domains?: string[]): Promise<PaymentFailure[]>
  close(): Promise<void>
}

const CHECK_KINDS = ["check", "search", "brief"]
// Calls that aren't an agent checking an API: the site's own pages (which say
// so) and bare Node fetches, which is how they arrived before they did.
const NOT_AGENTS = ["402reviews-site", "node", "402reviews-h2h"]
const fromAgent = (event: { kind: string; client: string | null }) =>
  CHECK_KINDS.includes(event.kind) && !NOT_AGENTS.includes(event.client ?? "")

export async function postgresApiReviewStore(
  databaseUrl: string
): Promise<ApiReviewStore> {
  const client = postgres(databaseUrl, { max: 5, onnotice: () => {} })
  const db = drizzle(client)
  await migrate(db, {
    migrationsFolder: new URL("../../../drizzle", import.meta.url).pathname,
  })
  return withAmendments({
    async getReview(id) {
      const [row] = await db.select().from(apiReviews).where(eq(apiReviews.id, id))
      return row ?? null
    },
    async insertReviewUpdate(update) {
      await db.insert(reviewUpdates).values(update)
    },
    async insertReviewRefund(refund) {
      try {
        const [row] = await db.insert(reviewRefunds).values(refund).returning()
        return row
      } catch (error) {
        const pg =
          (error as { cause?: Record<string, string> }).cause ??
          (error as Record<string, string>)
        if (pg?.code === "23505") throw new RefundAlreadyUsedError()
        throw error
      }
    },
    async amendmentsFor(ids) {
      if (ids.length === 0) return { updates: [], refunds: [] }
      const [updates, refunds] = await Promise.all([
        db.select().from(reviewUpdates).where(inArray(reviewUpdates.reviewId, ids)),
        db.select().from(reviewRefunds).where(inArray(reviewRefunds.reviewId, ids)),
      ])
      return { updates, refunds }
    },
    async insert(review) {
      try {
        const [row] = await db.insert(apiReviews).values(review).returning()
        return row
      } catch (error) {
        const pg =
          (error as { cause?: Record<string, string> }).cause ??
          (error as Record<string, string>)
        if (pg?.code === "23505") throw new PaymentAlreadyReviewedError()
        throw error
      }
    },
    listBySubdomains: (domains) =>
      domains.length
        ? db
            .select()
            .from(apiReviews)
            .where(
              or(
                ...domains.map((domain) =>
                  like(apiReviews.domain, `%.${domain}`)
                )
              )
            )
            .orderBy(desc(apiReviews.createdAt))
        : Promise.resolve([]),
    listByDomains: (domains) =>
      domains.length
        ? db
            .select()
            .from(apiReviews)
            .where(inArray(apiReviews.domain, domains))
            .orderBy(desc(apiReviews.createdAt))
        : Promise.resolve([]),
    listByTask: (task) =>
      db
        .select()
        .from(apiReviews)
        .where(eq(apiReviews.task, task))
        .orderBy(desc(apiReviews.createdAt))
        .limit(2000),
    async usedReferences(references) {
      if (references.length === 0) return new Set()
      const rows = await db
        .select({ reference: apiReviews.paymentReference })
        .from(apiReviews)
        .where(inArray(apiReviews.paymentReference, references))
      return new Set(rows.map((row) => row.reference))
    },
    async useProof(key, expiresAt) {
      await db.delete(usedProofs).where(lt(usedProofs.expiresAt, sql`now()`))
      const rows = await db
        .insert(usedProofs)
        .values({ key, expiresAt })
        .onConflictDoNothing()
        .returning({ key: usedProofs.key })
      return rows.length === 1
    },
    listRecent: (limit) =>
      db
        .select()
        .from(apiReviews)
        .orderBy(desc(apiReviews.createdAt))
        .limit(limit),
    async savePending(pending) {
      await db
        .delete(pendingReviews)
        .where(lt(pendingReviews.expiresAt, sql`now()`))
      await db.insert(pendingReviews).values(pending)
    },
    async getPending(id) {
      const [row] = await db
        .select()
        .from(pendingReviews)
        .where(eq(pendingReviews.id, id))
      return row ?? null
    },
    async deletePending(id) {
      await db.delete(pendingReviews).where(eq(pendingReviews.id, id))
    },
    async deleteKey(keyHash) {
      await db.delete(apiKeys).where(eq(apiKeys.keyHash, keyHash))
    },
    async saveHealth(health) {
      await db
        .insert(endpointHealth)
        .values(health)
        .onConflictDoUpdate({ target: endpointHealth.url, set: health })
    },
    async getHealth(urls) {
      if (urls.length === 0) return new Map()
      const rows = await db
        .select()
        .from(endpointHealth)
        .where(inArray(endpointHealth.url, urls))
      return new Map(rows.map((row) => [row.url, row]))
    },
    listHealthByDomains: (domains) =>
      domains.length
        ? db
            .select()
            .from(endpointHealth)
            .where(inArray(endpointHealth.domain, domains))
        : Promise.resolve([]),
    async listHealthDomains() {
      const rows = await db
        .selectDistinct({ domain: endpointHealth.domain })
        .from(endpointHealth)
      return rows.map((row) => row.domain)
    },
    async stats() {
      const [[reviewRow], [usageRow], [healthRow]] = await Promise.all([
        db
          .select({
            reviews: sql<number>`count(*)::int`,
            apisReviewed: sql<number>`count(distinct ${apiReviews.domain})::int`,
            buyers: sql<number>`count(distinct ${apiReviews.wallet})::int`,
            paidUsd: sql<number>`coalesce(sum(${apiReviews.priceUsd}), 0)::float8`,
          })
          .from(apiReviews),
        db
          .select({ checks: sql<number>`count(*)::int` })
          .from(usageEvents)
          .where(
            and(
              inArray(usageEvents.kind, CHECK_KINDS),
              or(isNull(usageEvents.client), notInArray(usageEvents.client, NOT_AGENTS))
            )
          ),
        db
          .select({ apisTracked: sql<number>`count(distinct ${endpointHealth.domain})::int` })
          .from(endpointHealth),
      ])
      return {
        ...reviewRow,
        paidUsd: Number(reviewRow.paidUsd),
        checks: usageRow.checks,
        apisTracked: Math.max(healthRow.apisTracked, reviewRow.apisReviewed),
      }
    },
    async insertPaymentFailure(report) {
      const [row] = await db.insert(paymentFailures).values(report).returning()
      return row
    },
    listPaymentFailures: (domains) =>
      domains
        ? domains.length > 0
          ? db
              .select()
              .from(paymentFailures)
              .where(inArray(paymentFailures.domain, domains))
          : Promise.resolve([])
        : db
            .select()
            .from(paymentFailures)
            .orderBy(desc(paymentFailures.createdAt))
            .limit(5000),
    async getProfiles(domains) {
      if (domains.length === 0) return new Map()
      const rows = await db
        .select()
        .from(serviceProfiles)
        .where(inArray(serviceProfiles.domain, domains))
      return new Map(rows.map((row) => [row.domain, row]))
    },
    async saveProfile(profile) {
      await db
        .insert(serviceProfiles)
        .values(profile)
        .onConflictDoUpdate({ target: serviceProfiles.domain, set: profile })
    },
    async getCode(email) {
      const [row] = await db
        .select()
        .from(authCodes)
        .where(eq(authCodes.email, email))
      return row ?? null
    },
    async saveCode(code) {
      await db
        .insert(authCodes)
        .values(code)
        .onConflictDoUpdate({ target: authCodes.email, set: code })
    },
    async bumpCodeAttempts(email) {
      await db
        .update(authCodes)
        .set({ attempts: sql`${authCodes.attempts} + 1` })
        .where(eq(authCodes.email, email))
    },
    async deleteCode(email) {
      await db.delete(authCodes).where(eq(authCodes.email, email))
    },
    async upsertUser(user) {
      const [row] = await db
        .insert(users)
        .values(user)
        .onConflictDoUpdate({
          target: users.email,
          set: { lastSeenAt: new Date() },
        })
        .returning()
      return row
    },
    async insertKey(keyHash, userId) {
      await db.insert(apiKeys).values({ keyHash, userId })
    },
    async userForKey(keyHash) {
      const [row] = await db
        .select({ user: users })
        .from(apiKeys)
        .innerJoin(users, eq(apiKeys.userId, users.id))
        .where(eq(apiKeys.keyHash, keyHash))
      return row?.user ?? null
    },
    async setAutoReview(userId, enabled) {
      const [row] = await db
        .update(users)
        .set({ autoReview: enabled, autoReviewAt: new Date() })
        .where(eq(users.id, userId))
        .returning()
      return row
    },
    async recordUsage(event) {
      await db.insert(usageEvents).values(event)
    },
    listUsage: () => db.select().from(usageEvents),
    listUsers: () => db.select().from(users).orderBy(desc(users.createdAt)),
    usageByDay(since) {
      const day = sql<string>`to_char(${usageEvents.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`
      return db
        .select({
          day,
          userId: usageEvents.userId,
          kind: usageEvents.kind,
          requests: sql<number>`count(*)::int`,
        })
        .from(usageEvents)
        .where(gte(usageEvents.createdAt, since))
        .groupBy(day, usageEvents.userId, usageEvents.kind)
    },
    async usageByUser() {
      const rows = await db
        .select({
          userId: usageEvents.userId,
          lastAt: sql<Date>`max(${usageEvents.createdAt})`.mapWith(
            usageEvents.createdAt
          ),
          requests: sql<number>`count(*)::int`,
        })
        .from(usageEvents)
        .where(isNotNull(usageEvents.userId))
        .groupBy(usageEvents.userId)
      return rows.map((row) => ({ ...row, userId: row.userId as string }))
    },
    usageClients: (since, limit) =>
      db
        .select({
          client: usageEvents.client,
          requests: sql<number>`count(*)::int`,
        })
        .from(usageEvents)
        .where(gte(usageEvents.createdAt, since))
        .groupBy(usageEvents.client)
        .orderBy(desc(sql`count(*)`))
        .limit(limit),
    async saveAdminSession(session) {
      await db
        .delete(adminSessions)
        .where(lt(adminSessions.expiresAt, sql`now()`))
      await db.insert(adminSessions).values(session)
    },
    async adminSession(tokenHash) {
      const [row] = await db
        .select()
        .from(adminSessions)
        .where(eq(adminSessions.tokenHash, tokenHash))
      return row ?? null
    },
    async deleteAdminSession(tokenHash) {
      await db
        .delete(adminSessions)
        .where(eq(adminSessions.tokenHash, tokenHash))
    },
    async saveMerchantSession(session) {
      await db
        .delete(merchantSessions)
        .where(lt(merchantSessions.expiresAt, sql`now()`))
      await db.insert(merchantSessions).values(session)
    },
    async merchantSession(tokenHash) {
      const [row] = await db
        .select()
        .from(merchantSessions)
        .where(eq(merchantSessions.tokenHash, tokenHash))
      return row ?? null
    },
    async deleteMerchantSession(tokenHash) {
      await db
        .delete(merchantSessions)
        .where(eq(merchantSessions.tokenHash, tokenHash))
    },
    async insertProviderKey(key) {
      await db.insert(providerKeys).values(key)
    },
    async providerKey(keyHash) {
      const [row] = await db
        .select()
        .from(providerKeys)
        .where(
          and(eq(providerKeys.keyHash, keyHash), isNull(providerKeys.revokedAt))
        )
      return row ?? null
    },
    providerKeys: (email) =>
      db
        .select()
        .from(providerKeys)
        .where(and(eq(providerKeys.email, email), isNull(providerKeys.revokedAt)))
        .orderBy(desc(providerKeys.createdAt)),
    async revokeProviderKey(id, email) {
      const rows = await db
        .update(providerKeys)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(providerKeys.id, id),
            eq(providerKeys.email, email),
            isNull(providerKeys.revokedAt)
          )
        )
        .returning({ id: providerKeys.id })
      return rows.length > 0
    },
    async touchProviderKey(id) {
      await db
        .update(providerKeys)
        .set({ lastUsedAt: new Date() })
        .where(eq(providerKeys.id, id))
    },
    async recordMerchantEvent(event) {
      await db.insert(merchantEvents).values(event)
    },
    merchantEvents: (limit) =>
      db
        .select()
        .from(merchantEvents)
        .orderBy(desc(merchantEvents.createdAt))
        .limit(limit),
    async saveHeadToHead(row) {
      await db.insert(headToHeads).values(row).onConflictDoNothing()
    },
    headToHeads: ({ weeks, task }) =>
      weeks.length === 0
        ? Promise.resolve([])
        : db
            .select()
            .from(headToHeads)
            .where(
              and(
                inArray(headToHeads.week, weeks),
                task ? eq(headToHeads.task, task) : undefined
              )
            )
            .orderBy(asc(headToHeads.createdAt)),
    weeklyEmailPrefs: (emails) =>
      emails.length === 0
        ? Promise.resolve([])
        : db.select().from(weeklyEmailPrefs).where(inArray(weeklyEmailPrefs.email, emails)),
    async ensureWeeklyEmailPref(email, token) {
      await db.insert(weeklyEmailPrefs).values({ email, token }).onConflictDoNothing()
      const [row] = await db.select().from(weeklyEmailPrefs).where(eq(weeklyEmailPrefs.email, email))
      return row
    },
    async weeklyEmailPrefByToken(token) {
      const [row] = await db.select().from(weeklyEmailPrefs).where(eq(weeklyEmailPrefs.token, token))
      return row ?? null
    },
    async setWeeklyEmailsOff(token, offAt) {
      const [row] = await db
        .update(weeklyEmailPrefs)
        .set({ offAt })
        .where(eq(weeklyEmailPrefs.token, token))
        .returning()
      return row ?? null
    },
    async startWeeklyEmail(row) {
      const inserted = await db
        .insert(weeklyEmails)
        .values(row)
        .onConflictDoNothing()
        .returning({ id: weeklyEmails.id })
      return inserted.length > 0
    },
    async finishWeeklyEmail(id, sent) {
      await db
        .update(weeklyEmails)
        .set({ status: "sent", ...sent })
        .where(eq(weeklyEmails.id, id))
    },
    async dropWeeklyEmail(id) {
      await db
        .delete(weeklyEmails)
        .where(and(eq(weeklyEmails.id, id), eq(weeklyEmails.status, "sending")))
    },
    weeklyEmailSends: (week) =>
      db
        .select()
        .from(weeklyEmails)
        .where(eq(weeklyEmails.week, week))
        .orderBy(asc(weeklyEmails.createdAt)),
    async saveOauthClient(client) {
      await db.insert(oauthClients).values(client)
    },
    async oauthClient(id) {
      const [row] = await db
        .select()
        .from(oauthClients)
        .where(eq(oauthClients.id, id))
      return row ?? null
    },
    async saveOauthCode(code) {
      await db.delete(oauthCodes).where(lt(oauthCodes.expiresAt, sql`now()`))
      await db.insert(oauthCodes).values(code)
    },
    async useOauthCode(codeHash) {
      const [row] = await db
        .update(oauthCodes)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(oauthCodes.codeHash, codeHash),
            isNull(oauthCodes.usedAt),
            gte(oauthCodes.expiresAt, sql`now()`)
          )
        )
        .returning()
      return row ?? null
    },
    claimsFor: ({ email, domain }) =>
      db
        .select()
        .from(merchantClaims)
        .where(
          and(
            email ? eq(merchantClaims.email, email) : undefined,
            domain ? eq(merchantClaims.domain, domain) : undefined
          )
        )
        .orderBy(desc(merchantClaims.createdAt)),
    async saveClaim(claim) {
      await db
        .insert(merchantClaims)
        .values(claim)
        .onConflictDoUpdate({ target: merchantClaims.id, set: claim })
    },
    async merchantProfiles(domains) {
      if (domains.length === 0) return new Map()
      const rows = await db
        .select()
        .from(merchantProfiles)
        .where(inArray(merchantProfiles.domain, domains))
      return new Map(rows.map((row) => [row.domain, row]))
    },
    async deleteClaim(id) {
      await db.delete(merchantClaims).where(eq(merchantClaims.id, id))
    },
    async deleteMerchantProfile(domain) {
      await db.delete(merchantProfiles).where(eq(merchantProfiles.domain, domain))
    },
    async saveMerchantProfile(profile) {
      await db
        .insert(merchantProfiles)
        .values(profile)
        .onConflictDoUpdate({ target: merchantProfiles.domain, set: profile })
    },
    async merchantAccount(email) {
      const [row] = await db
        .select()
        .from(merchantAccounts)
        .where(eq(merchantAccounts.email, email))
      return row ?? null
    },
    async merchantAccountByCode(code) {
      const [row] = await db
        .select()
        .from(merchantAccounts)
        .where(eq(merchantAccounts.inviteCode, code))
      return row ?? null
    },
    async createMerchantAccount(account) {
      await db.insert(merchantAccounts).values(account).onConflictDoNothing({ target: merchantAccounts.email })
      const [row] = await db
        .select()
        .from(merchantAccounts)
        .where(eq(merchantAccounts.email, account.email))
      return row
    },
    async setTourDone(email, at) {
      await db
        .update(merchantAccounts)
        .set({ tourDoneAt: at })
        .where(eq(merchantAccounts.email, email))
    },
    async insertInvite(invite) {
      const rows = await db
        .insert(merchantInvites)
        .values(invite)
        .onConflictDoNothing({ target: merchantInvites.inviteeEmail })
        .returning()
      return rows.length > 0
    },
    async inviteFor(inviteeEmail) {
      const [row] = await db
        .select()
        .from(merchantInvites)
        .where(eq(merchantInvites.inviteeEmail, inviteeEmail))
      return row ?? null
    },
    invitesFrom: (inviterEmail) =>
      db
        .select()
        .from(merchantInvites)
        .where(eq(merchantInvites.inviterEmail, inviterEmail))
        .orderBy(desc(merchantInvites.createdAt)),
    async rewardInvite(inviteeEmail, domain, at) {
      try {
        const [row] = await db
          .update(merchantInvites)
          .set({ status: "rewarded", domain, rewardedAt: at })
          .where(
            and(
              eq(merchantInvites.inviteeEmail, inviteeEmail),
              eq(merchantInvites.status, "pending")
            )
          )
          .returning()
        return row ?? null
      } catch (error) {
        const code =
          (error as { code?: string }).code ??
          (error as { cause?: { code?: string } }).cause?.code
        if (code === "23505") return null
        throw error
      }
    },
    seedCredits: (email) =>
      db
        .select()
        .from(seedCredits)
        .where(eq(seedCredits.email, email))
        .orderBy(desc(seedCredits.createdAt)),
    async seedCredit(id) {
      const [row] = await db.select().from(seedCredits).where(eq(seedCredits.id, id))
      return row ?? null
    },
    async addSeedCredit(credit) {
      const rows = await db
        .insert(seedCredits)
        .values(credit)
        .onConflictDoNothing({ target: seedCredits.id })
        .returning()
      return rows.length > 0
    },
    async setSeedCredit(credit) {
      if (credit.endpoints === 0) {
        await db.delete(seedCredits).where(eq(seedCredits.id, credit.id))
        return
      }
      await db
        .insert(seedCredits)
        .values(credit)
        .onConflictDoUpdate({
          target: seedCredits.id,
          set: { endpoints: credit.endpoints, detail: credit.detail },
        })
    },
    async insertSeedingRequest(request) {
      await db.insert(seedingRequests).values(request)
    },
    seedingRequests: (filter = {}) =>
      db
        .select()
        .from(seedingRequests)
        .where(
          and(
            filter.email ? eq(seedingRequests.email, filter.email) : undefined,
            filter.domain
              ? eq(seedingRequests.domain, filter.domain)
              : undefined,
            filter.status
              ? eq(seedingRequests.status, filter.status)
              : undefined
          )
        )
        .orderBy(desc(seedingRequests.createdAt))
        .limit(500),
    async seedingRequest(id) {
      const [row] = await db
        .select()
        .from(seedingRequests)
        .where(eq(seedingRequests.id, id))
      return row ?? null
    },
    async changeSeedingRequest(id, change, from) {
      const [row] = await db
        .update(seedingRequests)
        .set({ ...change, updatedAt: new Date() })
        .where(
          and(eq(seedingRequests.id, id), inArray(seedingRequests.status, from))
        )
        .returning()
      return row ?? null
    },
    async claimNextSeeding(now) {
      const [row] = await db
        .update(seedingRequests)
        .set({ status: "running", startedAt: now, updatedAt: now })
        .where(
          eq(
            seedingRequests.id,
            sql`(select id from seeding_requests where status = 'queued' order by paid_at asc nulls last, created_at asc limit 1 for update skip locked)`
          )
        )
        .returning()
      return row ?? null
    },
    async insertSeedingCall(call) {
      await db.insert(seedingCalls).values(call)
    },
    seedingCalls: (requestId) =>
      db
        .select()
        .from(seedingCalls)
        .where(eq(seedingCalls.requestId, requestId))
        .orderBy(asc(seedingCalls.createdAt)),
    async seedingSpendSince(since) {
      const [row] = await db
        .select({
          total: sql<number>`coalesce(sum(${seedingCalls.priceUsd}), 0)::float8`,
        })
        .from(seedingCalls)
        .where(gte(seedingCalls.createdAt, since))
      return Number(row?.total ?? 0)
    },
    async saveSeedingResult(result) {
      await db
        .insert(seedingResults)
        .values(result)
        .onConflictDoUpdate({
          target: [seedingResults.requestId, seedingResults.url],
          set: {
            outcome: result.outcome,
            reviewId: result.reviewId,
            detail: result.detail,
          },
        })
    },
    seedingResults: async (requestIds) =>
      requestIds.length === 0
        ? []
        : db
            .select()
            .from(seedingResults)
            .where(inArray(seedingResults.requestId, requestIds)),
    async dropUnreviewedResults(requestId) {
      await db
        .delete(seedingResults)
        .where(
          and(
            eq(seedingResults.requestId, requestId),
            ne(seedingResults.outcome, "reviewed")
          )
        )
    },
    async setSeedingStatus(id, status) {
      const [row] = await db
        .update(seedingRequests)
        .set({ status, updatedAt: new Date() })
        .where(eq(seedingRequests.id, id))
        .returning()
      return row ?? null
    },
    async updateSeedingRequest(id, change) {
      const [row] = await db
        .update(seedingRequests)
        .set({ ...change, updatedAt: new Date() })
        .where(
          and(
            eq(seedingRequests.id, id),
            inArray(seedingRequests.status, ["open", "awaiting_payment"])
          )
        )
        .returning()
      return row ?? null
    },
    close: () => client.end(),
  })
}

// Lists hand back reviews as they stand: with their updates and refunds.
function withAmendments(store: ApiReviewStore): ApiReviewStore {
  const amend = async (rows: ApiReview[]) => {
    if (rows.length === 0) return rows
    const { updates, refunds } = await store.amendmentsFor(rows.map((row) => row.id))
    return applyAmendments(rows, updates, refunds)
  }
  return {
    ...store,
    listByDomains: async (domains) => amend(await store.listByDomains(domains)),
    listBySubdomains: async (domains) => amend(await store.listBySubdomains(domains)),
    listByTask: async (task) => amend(await store.listByTask(task)),
    listRecent: async (limit) => amend(await store.listRecent(limit)),
    async getReview(id) {
      const row = await store.getReview(id)
      return row ? ((await amend([row]))[0] ?? null) : null
    },
  }
}

// Same behaviour without a database, for tests and local runs.
export function memoryApiReviewStore(): ApiReviewStore {
  const rows: ApiReview[] = []
  const proofs = new Map<string, Date>()
  const codes = new Map<string, AuthCode>()
  const accounts = new Map<string, ApiUser>()
  const keys = new Map<string, string>()
  const usage: (UsageEvent & { createdAt: Date })[] = []
  const sessions = new Map<string, AdminSession>()
  const merchantLogins = new Map<string, MerchantSession>()
  const providerKeyRows = new Map<string, ProviderKey>()
  const oauthApps = new Map<string, OauthClient>()
  const merchantLog: MerchantEvent[] = []
  const headToHeadRows: HeadToHeadTry[] = []
  const weeklyPrefs = new Map<string, WeeklyEmailPref>()
  const weeklySends = new Map<string, WeeklyEmailSend>()
  const oauthGrants = new Map<string, OauthCode>()
  const claims = new Map<string, MerchantClaim>()
  const merchantPages = new Map<string, MerchantProfile>()
  const seeding: SeedingRequest[] = []
  const seedingCallRows: SeedingCall[] = []
  const seedingResultRows: SeedingResult[] = []
  const merchantAccountRows = new Map<string, MerchantAccount>()
  const inviteRows = new Map<string, MerchantInvite>()
  const creditRows = new Map<string, SeedCredit>()
  const profiles = new Map<string, ServiceProfile>()
  const pending = new Map<string, PendingReview>()
  const health = new Map<string, EndpointHealth>()
  const failures: PaymentFailure[] = []
  const updateRows: ReviewUpdate[] = []
  const refundRows: ReviewRefund[] = []
  const newestFirst = (list: ApiReview[]) =>
    [...list].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
  return withAmendments({
    getReview: async (id) => rows.find((row) => row.id === id) ?? null,
    async insertReviewUpdate(update) {
      updateRows.push({ ...update })
    },
    async insertReviewRefund(refund) {
      if (refundRows.some((r) => r.reviewId === refund.reviewId || r.reference === refund.reference)) {
        throw new RefundAlreadyUsedError()
      }
      const row = { ...refund, createdAt: new Date() }
      refundRows.push(row)
      return row
    },
    amendmentsFor: async (ids) => ({
      updates: updateRows.filter((u) => ids.includes(u.reviewId)),
      refunds: refundRows.filter((r) => ids.includes(r.reviewId)),
    }),
    async insert(review) {
      if (rows.some((r) => r.paymentReference === review.paymentReference)) {
        throw new PaymentAlreadyReviewedError()
      }
      const row = { ...review, createdAt: new Date() }
      rows.push(row)
      return row
    },
    listBySubdomains: async (domains) =>
      newestFirst(
        rows.filter((row) =>
          domains.some((domain) => row.domain.endsWith(`.${domain}`))
        )
      ),
    listByDomains: async (domains) =>
      newestFirst(rows.filter((row) => domains.includes(row.domain))),
    listByTask: async (task) =>
      newestFirst(rows.filter((row) => row.task === task)),
    usedReferences: async (references) =>
      new Set(
        rows
          .map((row) => row.paymentReference)
          .filter((reference) => references.includes(reference))
      ),
    async useProof(key, expiresAt) {
      const now = new Date()
      for (const [k, at] of proofs) if (at < now) proofs.delete(k)
      if (proofs.has(key)) return false
      proofs.set(key, expiresAt)
      return true
    },
    listRecent: async (limit) => newestFirst(rows).slice(0, limit),
    getProfiles: async (domains) =>
      new Map(
        domains.flatMap((domain) => {
          const profile = profiles.get(domain)
          return profile ? [[domain, profile]] : []
        })
      ),
    async saveProfile(profile) {
      profiles.set(profile.domain, profile)
    },
    async savePending(review) {
      pending.set(review.id, review)
    },
    getPending: async (id) => pending.get(id) ?? null,
    async deletePending(id) {
      pending.delete(id)
    },
    async deleteKey(keyHash) {
      keys.delete(keyHash)
    },
    async saveHealth(row) {
      health.set(row.url, row)
    },
    getHealth: async (urls) =>
      new Map(
        urls.flatMap((url) => {
          const row = health.get(url)
          return row ? [[url, row]] : []
        })
      ),
    listHealthByDomains: async (domains) =>
      [...health.values()].filter((row) => domains.includes(row.domain)),
    listHealthDomains: async () => [
      ...new Set([...health.values()].map((row) => row.domain)),
    ],
    async stats() {
      const apisReviewed = new Set(rows.map((row) => row.domain)).size
      return {
        reviews: rows.length,
        apisReviewed,
        buyers: new Set(rows.map((row) => row.wallet)).size,
        paidUsd: rows.reduce((sum, row) => sum + (row.priceUsd ?? 0), 0),
        checks: usage.filter(fromAgent).length,
        apisTracked: Math.max(new Set([...health.values()].map((row) => row.domain)).size, apisReviewed),
      }
    },
    async insertPaymentFailure(report) {
      const row = { ...report, createdAt: new Date() }
      failures.push(row)
      return row
    },
    listPaymentFailures: async (domains) =>
      domains
        ? failures.filter((row) => domains.includes(row.domain))
        : [...failures],
    getCode: async (email) => codes.get(email) ?? null,
    async saveCode(code) {
      codes.set(code.email, code)
    },
    async bumpCodeAttempts(email) {
      const code = codes.get(email)
      if (code) codes.set(email, { ...code, attempts: code.attempts + 1 })
    },
    async deleteCode(email) {
      codes.delete(email)
    },
    async upsertUser({ id, email }) {
      const now = new Date()
      const user = accounts.get(email) ?? {
        id,
        email,
        createdAt: now,
        lastSeenAt: now,
        autoReview: false,
        autoReviewAt: null,
      }
      accounts.set(email, { ...user, lastSeenAt: now })
      return accounts.get(email) as ApiUser
    },
    async insertKey(keyHash, userId) {
      keys.set(keyHash, userId)
    },
    userForKey: async (keyHash) =>
      [...accounts.values()].find((u) => u.id === keys.get(keyHash)) ?? null,
    async setAutoReview(userId, enabled) {
      const user = [...accounts.values()].find((u) => u.id === userId)
      if (!user) throw new Error(`No user ${userId}`)
      const updated = { ...user, autoReview: enabled, autoReviewAt: new Date() }
      accounts.set(user.email, updated)
      return updated
    },
    async recordUsage(event) {
      usage.push({ ...event, createdAt: new Date() })
    },
    listUsage: async () => usage,
    listUsers: async () =>
      [...accounts.values()].sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime()
      ),
    async usageByDay(since) {
      const groups = new Map<string, UsageDay>()
      for (const event of usage) {
        if (event.createdAt < since) continue
        const day = event.createdAt.toISOString().slice(0, 10)
        const key = `${day}|${event.userId}|${event.kind}`
        const group = groups.get(key) ?? {
          day,
          userId: event.userId,
          kind: event.kind,
          requests: 0,
        }
        group.requests += 1
        groups.set(key, group)
      }
      return [...groups.values()]
    },
    async usageByUser() {
      const groups = new Map<string, UsageUser>()
      for (const event of usage) {
        if (!event.userId) continue
        const group = groups.get(event.userId) ?? {
          userId: event.userId,
          lastAt: event.createdAt,
          requests: 0,
        }
        group.requests += 1
        if (event.createdAt > group.lastAt) group.lastAt = event.createdAt
        groups.set(event.userId, group)
      }
      return [...groups.values()]
    },
    async usageClients(since, limit) {
      const counts = new Map<string | null, number>()
      for (const event of usage) {
        if (event.createdAt < since) continue
        counts.set(event.client, (counts.get(event.client) ?? 0) + 1)
      }
      return [...counts]
        .map(([client, requests]) => ({ client, requests }))
        .sort((a, b) => b.requests - a.requests)
        .slice(0, limit)
    },
    async saveAdminSession(session) {
      sessions.set(session.tokenHash, { ...session, createdAt: new Date() })
    },
    adminSession: async (tokenHash) => sessions.get(tokenHash) ?? null,
    async deleteAdminSession(tokenHash) {
      sessions.delete(tokenHash)
    },
    async saveMerchantSession(session) {
      merchantLogins.set(session.tokenHash, {
        ...session,
        createdAt: new Date(),
      })
    },
    merchantSession: async (tokenHash) => merchantLogins.get(tokenHash) ?? null,
    async deleteMerchantSession(tokenHash) {
      merchantLogins.delete(tokenHash)
    },
    async insertProviderKey(key) {
      providerKeyRows.set(key.id, {
        ...key,
        createdAt: new Date(),
        lastUsedAt: null,
        revokedAt: null,
      })
    },
    providerKey: async (keyHash) =>
      [...providerKeyRows.values()].find(
        (key) => key.keyHash === keyHash && !key.revokedAt
      ) ?? null,
    // Newest first; keys made in the same millisecond keep the later one first.
    providerKeys: async (email) =>
      [...providerKeyRows.values()]
        .reverse()
        .filter((key) => key.email === email && !key.revokedAt)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
    async revokeProviderKey(id, email) {
      const key = providerKeyRows.get(id)
      if (!key || key.email !== email || key.revokedAt) return false
      providerKeyRows.set(id, { ...key, revokedAt: new Date() })
      return true
    },
    async touchProviderKey(id) {
      const key = providerKeyRows.get(id)
      if (key) providerKeyRows.set(id, { ...key, lastUsedAt: new Date() })
    },
    async recordMerchantEvent(event) {
      merchantLog.push({ ...event, createdAt: new Date() })
    },
    merchantEvents: async (limit) => [...merchantLog].reverse().slice(0, limit),
    async saveHeadToHead(row) {
      const taken = headToHeadRows.some(
        (other) => other.task === row.task && other.week === row.week && other.promptId === row.promptId
      )
      if (!taken) headToHeadRows.push({ ...row, createdAt: new Date() })
    },
    headToHeads: async ({ weeks, task }) =>
      headToHeadRows.filter((row) => weeks.includes(row.week) && (!task || row.task === task)),
    weeklyEmailPrefs: async (emails) => [...weeklyPrefs.values()].filter((pref) => emails.includes(pref.email)),
    async ensureWeeklyEmailPref(email, token) {
      const existing = weeklyPrefs.get(email)
      if (existing) return existing
      const pref = { email, token, offAt: null, createdAt: new Date() }
      weeklyPrefs.set(email, pref)
      return pref
    },
    weeklyEmailPrefByToken: async (token) =>
      [...weeklyPrefs.values()].find((pref) => pref.token === token) ?? null,
    async setWeeklyEmailsOff(token, offAt) {
      const pref = [...weeklyPrefs.values()].find((pref) => pref.token === token)
      if (!pref) return null
      pref.offAt = offAt
      return pref
    },
    async startWeeklyEmail(row) {
      if (weeklySends.has(row.id)) return false
      weeklySends.set(row.id, { ...row, status: "sending", kind: null, subject: null, sentAt: null, createdAt: new Date() })
      return true
    },
    async finishWeeklyEmail(id, sent) {
      const row = weeklySends.get(id)
      if (row) Object.assign(row, { status: "sent", ...sent })
    },
    async dropWeeklyEmail(id) {
      if (weeklySends.get(id)?.status === "sending") weeklySends.delete(id)
    },
    weeklyEmailSends: async (week) => [...weeklySends.values()].filter((row) => row.week === week),
    async saveOauthClient(client) {
      oauthApps.set(client.id, { ...client, createdAt: new Date() })
    },
    oauthClient: async (id) => oauthApps.get(id) ?? null,
    async saveOauthCode(code) {
      oauthGrants.set(code.codeHash, { ...code, usedAt: null })
    },
    async useOauthCode(codeHash) {
      const code = oauthGrants.get(codeHash)
      if (!code || code.usedAt || code.expiresAt <= new Date()) return null
      const used = { ...code, usedAt: new Date() }
      oauthGrants.set(codeHash, used)
      return used
    },
    claimsFor: async ({ email, domain }) =>
      [...claims.values()]
        .filter(
          (claim) =>
            (!email || claim.email === email) &&
            (!domain || claim.domain === domain)
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
    async saveClaim(claim) {
      const verified = [...claims.values()].find(
        (other) =>
          other.id !== claim.id &&
          other.domain === claim.domain &&
          other.status === "verified"
      )
      if (verified && claim.status === "verified") {
        throw new Error("This domain is already verified by someone else")
      }
      claims.set(claim.id, claim)
    },
    merchantProfiles: async (domains) =>
      new Map(
        domains.flatMap((domain) => {
          const profile = merchantPages.get(domain)
          return profile ? [[domain, profile]] : []
        })
      ),
    async saveMerchantProfile(profile) {
      merchantPages.set(profile.domain, profile)
    },
    async deleteClaim(id) {
      claims.delete(id)
    },
    async deleteMerchantProfile(domain) {
      merchantPages.delete(domain)
    },
    merchantAccount: async (email) => merchantAccountRows.get(email) ?? null,
    merchantAccountByCode: async (code) =>
      [...merchantAccountRows.values()].find((row) => row.inviteCode === code) ?? null,
    async createMerchantAccount(account) {
      const existing = merchantAccountRows.get(account.email)
      if (existing) return existing
      const row = { ...account, tourDoneAt: null, createdAt: new Date() }
      merchantAccountRows.set(account.email, row)
      return row
    },
    async setTourDone(email, at) {
      const row = merchantAccountRows.get(email)
      if (row) merchantAccountRows.set(email, { ...row, tourDoneAt: at })
    },
    async insertInvite(invite) {
      if (inviteRows.has(invite.inviteeEmail)) return false
      inviteRows.set(invite.inviteeEmail, {
        ...invite,
        status: "pending",
        domain: null,
        createdAt: new Date(),
        rewardedAt: null,
      })
      return true
    },
    inviteFor: async (inviteeEmail) => inviteRows.get(inviteeEmail) ?? null,
    invitesFrom: async (inviterEmail) =>
      [...inviteRows.values()]
        .filter((row) => row.inviterEmail === inviterEmail)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
    async rewardInvite(inviteeEmail, domain, at) {
      const row = inviteRows.get(inviteeEmail)
      if (!row || row.status !== "pending") return null
      if ([...inviteRows.values()].some((other) => other.status === "rewarded" && other.domain === domain)) {
        return null
      }
      const rewarded = { ...row, status: "rewarded", domain, rewardedAt: at }
      inviteRows.set(inviteeEmail, rewarded)
      return rewarded
    },
    seedCredits: async (email) =>
      [...creditRows.values()]
        .filter((row) => row.email === email)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
    seedCredit: async (id) => creditRows.get(id) ?? null,
    async addSeedCredit(credit) {
      if (creditRows.has(credit.id)) return false
      creditRows.set(credit.id, { ...credit, createdAt: new Date() })
      return true
    },
    async setSeedCredit(credit) {
      if (credit.endpoints === 0) {
        creditRows.delete(credit.id)
        return
      }
      const existing = creditRows.get(credit.id)
      creditRows.set(credit.id, { ...credit, createdAt: existing?.createdAt ?? new Date() })
    },
    async insertSeedingRequest(request) {
      seeding.push(request)
    },
    seedingRequests: async (filter = {}) =>
      seeding
        .filter(
          (request) =>
            (!filter.email || request.email === filter.email) &&
            (!filter.domain || request.domain === filter.domain) &&
            (!filter.status || request.status === filter.status)
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
    seedingRequest: async (id) => seeding.find((row) => row.id === id) ?? null,
    async changeSeedingRequest(id, change, from) {
      const request = seeding.find(
        (row) => row.id === id && from.includes(row.status)
      )
      if (!request) return null
      if (
        change.paymentReference &&
        seeding.some(
          (row) => row !== request && row.paymentReference === change.paymentReference
        )
      ) {
        throw Object.assign(new Error("payment already used"), { code: "23505" })
      }
      Object.assign(request, change, { updatedAt: new Date() })
      return request
    },
    async claimNextSeeding(now) {
      const next = seeding
        .filter((row) => row.status === "queued")
        .sort(
          (a, b) =>
            (a.paidAt?.getTime() ?? Infinity) - (b.paidAt?.getTime() ?? Infinity) ||
            a.createdAt.getTime() - b.createdAt.getTime()
        )[0]
      if (!next) return null
      Object.assign(next, { status: "running", startedAt: now, updatedAt: now })
      return next
    },
    async insertSeedingCall(call) {
      seedingCallRows.push({ ...call, createdAt: new Date() })
    },
    seedingCalls: async (requestId) =>
      seedingCallRows.filter((call) => call.requestId === requestId),
    seedingSpendSince: async (since) =>
      seedingCallRows
        .filter((call) => call.createdAt >= since)
        .reduce((sum, call) => sum + (call.priceUsd ?? 0), 0),
    async saveSeedingResult(result) {
      const at = seedingResultRows.findIndex(
        (row) => row.requestId === result.requestId && row.url === result.url
      )
      const row = { ...result, createdAt: at >= 0 ? seedingResultRows[at].createdAt : new Date() }
      if (at >= 0) seedingResultRows[at] = row
      else seedingResultRows.push(row)
    },
    seedingResults: async (requestIds) =>
      seedingResultRows.filter((row) => requestIds.includes(row.requestId)),
    async dropUnreviewedResults(requestId) {
      for (let i = seedingResultRows.length - 1; i >= 0; i--) {
        const row = seedingResultRows[i]
        if (row.requestId === requestId && row.outcome !== "reviewed") seedingResultRows.splice(i, 1)
      }
    },
    async setSeedingStatus(id, status) {
      const request = seeding.find((row) => row.id === id)
      if (!request) return null
      request.status = status
      request.updatedAt = new Date()
      return request
    },
    async updateSeedingRequest(id, change) {
      const request = seeding.find(
        (row) =>
          row.id === id && ["open", "awaiting_payment"].includes(row.status)
      )
      if (!request) return null
      Object.assign(request, change, { updatedAt: new Date() })
      return request
    },
    close: async () => {},
  })
}
