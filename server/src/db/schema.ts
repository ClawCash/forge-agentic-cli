import { sql } from "drizzle-orm"
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"

export const reviews = pgTable(
  "reviews",
  {
    id: text("id").primaryKey(),
    agentRegistry: text("agent_registry").notNull(),
    agentId: text("agent_id").notNull(),
    endpoint: text("endpoint").notNull(),
    task: text("task").notNull(),
    outcome: text("outcome").notNull(),
    value: integer("value").notNull(),
    reviewer: text("reviewer").notNull(),
    // One review per payment: a settled payment can back only one review.
    paymentTransaction: text("payment_transaction").notNull().unique(),
    // The exact JSON served at the feedbackURI; documentHash is its keccak256.
    document: text("document").notNull(),
    documentHash: text("document_hash").notNull(),
    status: text("status").notNull().default("pending"),
    feedbackTransaction: text("feedback_transaction"),
    feedbackIndex: text("feedback_index"),
    // Set when a person approved this review with World ID: the approval used
    // and a hash of their app-specific World ID subject.
    humanVerified: boolean("human_verified").notNull().default(false),
    humanSubject: text("human_subject"),
    approvalId: text("approval_id"),
    // An extra review by a person who already has a counted one for this
    // agent and task, accepted only while ALLOW_REPEAT_HUMAN_REVIEWS is on.
    humanRepeat: boolean("human_repeat").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
  },
  (table) => [
    index("reviews_agent_task_idx").on(table.agentId, table.task),
    // One counted review per person, agent and task (repeats aside).
    uniqueIndex("reviews_one_per_human_idx")
      .on(table.humanSubject, table.agentId, table.task)
      .where(sql`${table.humanVerified} and not ${table.humanRepeat}`),
  ]
)

// A request for a person to approve one agent action (publishing a counted
// review, or a payment above the spending cap) by signing in with World ID.
export const approvals = pgTable("approvals", {
  id: text("id").primaryKey(),
  action: text("action").notNull(),
  agent: text("agent").notNull(),
  details: jsonb("details").$type<Record<string, string>>().notNull(),
  // pending → approved | denied | expired; approved → consumed (once).
  status: text("status").notNull().default("pending"),
  reason: text("reason"),
  // OpenID Connect state, nonce and PKCE verifier for the sign-in in progress.
  state: text("state").unique(),
  nonce: text("nonce"),
  codeVerifier: text("code_verifier"),
  humanSubject: text("human_subject"),
  acr: text("acr"),
  authTime: timestamp("auth_time", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
})

// Free, chain-agnostic reviews (the /v1 API). Each review is filed against one
// endpoint (`path`) and rolled up to its `domain`, and is backed by one settled
// payment from the reviewing wallet.
export const apiReviews = pgTable(
  "api_reviews",
  {
    id: text("id").primaryKey(),
    domain: text("domain").notNull(),
    path: text("path").notNull(),
    url: text("url").notNull(),
    task: text("task").notNull(),
    language: text("language"),
    format: text("format"),
    result: text("result").notNull(),
    listing: text("listing").notNull(),
    // Whether the call got the agent or its user to the outcome they needed,
    // and who said so.
    satisfaction: text("satisfaction").notNull(),
    satisfactionFrom: text("satisfaction_from").notNull().default("agent"),
    problems: jsonb("problems").$type<string[]>().notNull().default([]),
    checked: text("checked"),
    payAgain: text("pay_again"),
    tries: integer("tries"),
    // A short description of what the agent was trying to do.
    taskDescription: text("task_description"),
    promised: text("promised"),
    delivered: text("delivered"),
    note: text("note"),
    // "clean" notes are served; "held" notes looked like instructions or
    // personal data and are kept for moderation only.
    noteStatus: text("note_status").notNull().default("none"),
    wallet: text("wallet").notNull(),
    network: text("network").notNull(),
    // One review per settled payment.
    paymentReference: text("payment_reference").notNull().unique(),
    asset: text("asset").notNull(),
    amountAtomic: text("amount_atomic").notNull(),
    priceUsd: doublePrecision("price_usd"),
    paidAt: timestamp("paid_at", { withTimezone: true }).notNull(),
    proofMethod: text("proof_method").notNull(),
    userId: text("user_id"),
    // A receipt for the response being reviewed. It describes the output and
    // never holds its content.
    outputHash: text("output_hash"),
    outputStatus: integer("output_status"),
    outputType: text("output_type"),
    outputBytes: integer("output_bytes"),
    advertisedFields: jsonb("advertised_fields").$type<string[]>(),
    outputShape: jsonb("output_shape").$type<{
      fields: string[]
      items?: number
    }>(),
    latencyMs: integer("latency_ms"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("api_reviews_domain_idx").on(table.domain),
    index("api_reviews_task_idx").on(table.task),
  ]
)

// A reviewer's later change to their own review. The review as first filed
// never changes, since its fingerprint is in the public log: updates are kept
// in order, and the latest value of each field is what ratings use.
export const reviewUpdates = pgTable(
  "review_updates",
  {
    id: text("id").primaryKey(),
    reviewId: text("review_id").notNull(),
    userId: text("user_id").notNull(),
    result: text("result"),
    listing: text("listing"),
    satisfaction: text("satisfaction"),
    problems: jsonb("problems").$type<string[]>(),
    payAgain: text("pay_again"),
    delivered: text("delivered"),
    note: text("note"),
    noteStatus: text("note_status"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("review_updates_review_idx").on(table.reviewId)]
)

// A refund of a reviewed payment, checked on chain: the asset went back to
// the wallet that paid, after it paid. Added by the reviewer or by the API's
// verified owner; one refund per review, and one review per refund.
export const reviewRefunds = pgTable("review_refunds", {
  id: text("id").primaryKey(),
  reviewId: text("review_id").notNull().unique(),
  reference: text("reference").notNull().unique(),
  amountAtomic: text("amount_atomic").notNull(),
  refundedAt: timestamp("refunded_at", { withTimezone: true }).notNull(),
  addedBy: text("added_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
})

// Wallet proofs already spent, so a captured proof can't be replayed.
export const usedProofs = pgTable("used_proofs", {
  key: text("key").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
})

// Reviewers sign up with an email and a one-time code.
export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  // The user's standing permission to post reviews without being asked, and
  // when they gave it.
  autoReview: boolean("auto_review").notNull().default(false),
  autoReviewAt: timestamp("auto_review_at", { withTimezone: true }),
})

export const authCodes = pgTable("auth_codes", {
  email: text("email").primaryKey(),
  codeHash: text("code_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  attempts: integer("attempts").notNull().default(0),
  sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
})

// Only the hash of an API key is stored.
export const apiKeys = pgTable("api_keys", {
  keyHash: text("key_hash").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
})

// A signed-in admin dashboard session. Only the token's hash is stored, and the
// email must still be on ADMIN_EMAILS for it to work.
export const adminSessions = pgTable("admin_sessions", {
  tokenHash: text("token_hash").primaryKey(),
  email: text("email").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
})

// A signed-in merchant, by email. Only the token's hash is stored.
export const merchantSessions = pgTable("merchant_sessions", {
  tokenHash: text("token_hash").primaryKey(),
  email: text("email").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
})

// A merchant's key for the providers MCP: read-only access to the feedback on
// the domains that merchant has verified. Only its hash is stored. A key made
// by signing in from an app (Claude, Cursor and so on) carries that app's name;
// one made by hand on the dashboard has none.
export const providerKeys = pgTable("provider_keys", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  keyHash: text("key_hash").notNull().unique(),
  prefix: text("prefix").notNull(),
  name: text("name"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
})

// What merchants do, for the admin dashboard: signing in, claiming and
// verifying a domain, saving a profile, asking for seeding, keys and apps.
// Sessions expire and are deleted, so this is also the record of who signed up.
export const merchantEvents = pgTable(
  "merchant_events",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    kind: text("kind").notNull(),
    domain: text("domain"),
    detail: text("detail"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("merchant_events_created_idx").on(table.createdAt)]
)

// An app that registered itself to sign providers in to the providers MCP
// (OAuth dynamic client registration), such as Claude, Cursor or Codex.
export const oauthClients = pgTable("oauth_clients", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  redirectUris: jsonb("redirect_uris").$type<string[]>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
})

// A one-time code a signed-in provider approved for one of those apps. Only
// its hash is stored, and it's used once, within minutes.
export const oauthCodes = pgTable("oauth_codes", {
  codeHash: text("code_hash").primaryKey(),
  clientId: text("client_id").notNull(),
  email: text("email").notNull(),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
})

// A merchant's claim to an API's domain. It's verified once the domain shows
// the claim's code in a DNS TXT record or a well-known file; only one claim
// per domain can be verified.
export const merchantClaims = pgTable(
  "merchant_claims",
  {
    id: text("id").primaryKey(),
    domain: text("domain").notNull(),
    email: text("email").notNull(),
    code: text("code").notNull(),
    status: text("status").notNull().default("pending"),
    method: text("method"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("merchant_claims_domain_email_idx").on(
      table.domain,
      table.email
    ),
    uniqueIndex("merchant_claims_verified_idx")
      .on(table.domain)
      .where(sql`${table.status} = 'verified'`),
  ]
)

// What stays with a merchant across sessions: the code in their invite link,
// and when they finished or skipped the dashboard tour.
export const merchantAccounts = pgTable("merchant_accounts", {
  email: text("email").primaryKey(),
  inviteCode: text("invite_code").notNull().unique(),
  tourDoneAt: timestamp("tour_done_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
})

// A new merchant who signed up from another's invite link. Both get free
// endpoint seeds once the new merchant verifies a domain of their own that
// has a live paid endpoint. Each domain earns that once.
export const merchantInvites = pgTable(
  "merchant_invites",
  {
    inviteeEmail: text("invitee_email").primaryKey(),
    inviterEmail: text("inviter_email").notNull(),
    // pending → rewarded
    status: text("status").notNull().default("pending"),
    domain: text("domain"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    rewardedAt: timestamp("rewarded_at", { withTimezone: true }),
  },
  (table) => [
    index("merchant_invites_inviter_idx").on(table.inviterEmail),
    uniqueIndex("merchant_invites_domain_idx")
      .on(table.domain)
      .where(sql`${table.status} = 'rewarded'`),
  ]
)

// Free endpoint seeds, as a ledger: grants add, a seeding run takes. A
// merchant's balance is the sum. Each row's id names what it is for, such as
// one invite's reward or one run, so it is written once.
export const seedCredits = pgTable(
  "seed_credits",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    endpoints: integer("endpoints").notNull(),
    // welcome | invite_sent | invite_joined | run
    reason: text("reason").notNull(),
    detail: text("detail"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("seed_credits_email_idx").on(table.email)]
)

// What a verified merchant says about their API. Shown on its page; never
// part of a rating.
export const merchantProfiles = pgTable("merchant_profiles", {
  domain: text("domain").primaryKey(),
  name: text("name"),
  description: text("description"),
  docsUrl: text("docs_url"),
  specUrl: text("spec_url"),
  pricingUrl: text("pricing_url"),
  contactEmail: text("contact_email"),
  updatedBy: text("updated_by").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
})

// A verified merchant asking 402reviews to seed reviews of their endpoints.
// The provider pays for the run in USDC, never for a result: whatever the
// seeding agent finds gets published.
export const seedingRequests = pgTable(
  "seeding_requests",
  {
    id: text("id").primaryKey(),
    domain: text("domain").notNull(),
    email: text("email").notNull(),
    // `free` marks an endpoint a free endpoint seed paid for.
    endpoints: jsonb("endpoints")
      .$type<{ url: string; priceUsd: number; free?: boolean }[]>()
      .notNull(),
    notes: text("notes"),
    // Paid runs: awaiting_payment → queued → running → done | failed.
    // Requests from before paid seeding: open → seeded | declined.
    status: text("status").notNull().default("open"),
    // The quote, in dollars, and where it is paid: USDC on Base to payTo.
    priceUsd: doublePrecision("price_usd"),
    payTo: text("pay_to"),
    // The settled payment that queued the run. One payment pays for one run.
    payerWallet: text("payer_wallet"),
    paymentReference: text("payment_reference").unique(),
    paymentTransaction: text("payment_transaction"),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    // The seeding agent's session and what it cost at list price.
    sessionId: text("session_id"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    costUsd: doublePrecision("cost_usd"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("seeding_requests_domain_idx").on(table.domain),
    index("seeding_requests_status_idx").on(table.status),
  ]
)

// Every paid call the seeding agent made, as our server saw it. A seeded
// review's receipt fields come from here, not from the agent.
export const seedingCalls = pgTable(
  "seeding_calls",
  {
    id: text("id").primaryKey(),
    requestId: text("request_id").notNull(),
    url: text("url").notNull(),
    method: text("method").notNull(),
    status: integer("status"),
    contentType: text("content_type"),
    bytes: integer("bytes"),
    outputHash: text("output_hash"),
    latencyMs: integer("latency_ms"),
    network: text("network"),
    transaction: text("transaction"),
    priceUsd: doublePrecision("price_usd"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("seeding_calls_request_idx").on(table.requestId)]
)

// What happened to each endpoint in a run: a published review, or why not.
export const seedingResults = pgTable(
  "seeding_results",
  {
    id: text("id").primaryKey(),
    requestId: text("request_id").notNull(),
    url: text("url").notNull(),
    // reviewed | failed | not_run
    outcome: text("outcome").notNull(),
    reviewId: text("review_id"),
    detail: text("detail"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("seeding_results_endpoint_idx").on(table.requestId, table.url),
  ]
)

// One row per API request. No request or response content.
export const usageEvents = pgTable(
  "usage_events",
  {
    id: text("id").primaryKey(),
    userId: text("user_id"),
    kind: text("kind").notNull(),
    task: text("task"),
    domain: text("domain"),
    status: integer("status").notNull(),
    client: text("client"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("usage_events_user_idx").on(table.userId),
    index("usage_events_created_idx").on(table.createdAt),
  ]
)

// A checked review waiting for its wallet proof. Keeping it here means a wallet
// client only has to open one URL, with no custom headers or body.
export const pendingReviews = pgTable("pending_reviews", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id),
  body: jsonb("body").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
})

// The latest unpaid check of an endpoint. "live" means it answered with valid
// payment terms, not that a paid call will succeed.
export const endpointHealth = pgTable(
  "endpoint_health",
  {
    url: text("url").primaryKey(),
    domain: text("domain").notNull(),
    status: text("status").notNull(),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("endpoint_health_domain_idx").on(table.domain)]
)

// A payment an agent says failed without charging it, such as a seller
// rejecting a valid authorization. Unverified, since nothing settled, so it
// never affects a rating; it's shown beside one.
export const paymentFailures = pgTable(
  "payment_failures",
  {
    id: text("id").primaryKey(),
    domain: text("domain").notNull(),
    path: text("path").notNull(),
    task: text("task"),
    userId: text("user_id").notNull(),
    error: text("error").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("payment_failures_domain_idx").on(table.domain)]
)

// What an API's own site says about it, for its leaderboard card.
export const serviceProfiles = pgTable("service_profiles", {
  domain: text("domain").primaryKey(),
  name: text("name"),
  description: text("description"),
  iconType: text("icon_type"),
  iconData: text("icon_data"),
  // Where the site really answers, which isn't always the bare domain.
  siteUrl: text("site_url"),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
})

// One agent pick in a weekly head to head: given a task and every API
// reviewed for its category, which one an agent would pay for first, its
// second choice, and why it passed over each of the others. Nothing is paid.
export const headToHeads = pgTable(
  "head_to_heads",
  {
    id: text("id").primaryKey(),
    task: text("task").notNull(),
    // The Monday the run's week starts on, as YYYY-MM-DD.
    week: text("week").notNull(),
    promptId: text("prompt_id").notNull(),
    prompt: text("prompt").notNull(),
    model: text("model").notNull(),
    // Endpoint URLs in the order the agent saw them.
    candidates: jsonb("candidates").$type<string[]>().notNull(),
    pick: text("pick"),
    runnerUp: text("runner_up"),
    reason: text("reason").notNull(),
    passedOver: jsonb("passed_over")
      .$type<{ url: string; code: string; why: string }[]>()
      .notNull(),
    inputTokens: integer("input_tokens").notNull(),
    outputTokens: integer("output_tokens").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("head_to_heads_try_idx").on(table.task, table.week, table.promptId),
    index("head_to_heads_week_idx").on(table.week),
  ]
)

// Whether an address gets the weekly email. The token goes in the email's
// unsubscribe link, so the link never carries the address itself.
export const weeklyEmailPrefs = pgTable("weekly_email_prefs", {
  email: text("email").primaryKey(),
  token: text("token").notNull().unique(),
  offAt: timestamp("off_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
})

// Each weekly email: one per week, API and address. A row is written before
// the send, so two runs can't both send it; a failed send removes its row.
export const weeklyEmails = pgTable(
  "weekly_emails",
  {
    // week:domain:email
    id: text("id").primaryKey(),
    week: text("week").notNull(),
    domain: text("domain").notNull(),
    email: text("email").notNull(),
    // sending → sent
    status: text("status").notNull().default("sending"),
    kind: text("kind"),
    subject: text("subject"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("weekly_emails_week_idx").on(table.week)]
)
