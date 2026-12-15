// Sends the weekly email to the owner of each verified API. It goes out from
// Monday 14:00 UTC (9am in New York), once that week's head to heads for the
// API's category are all done, and at most once per week, API and address.
// A run that starts after Tuesday skips the week rather than send a stale one.
//
// WEEKLY_EMAILS turns it on: "preview" sends every report to ADMIN_EMAILS
// instead of the owners, and "on" sends to the owners.
//
// Each email has a one-click unsubscribe link (and List-Unsubscribe headers)
// that carries a random token, never the address.

import { createHash, randomBytes } from "node:crypto"
import { Hono } from "hono"
import { senderOf } from "./accounts.ts"
import { parseAdminEmails } from "./admin.ts"
import { CATEGORY_LABELS, HEAD_TO_HEAD_ASKS } from "./head-to-head-tasks.ts"
import { previousWeek, weeklyPicks } from "./head-to-head.ts"
import { domainHealth } from "./health.ts"
import { DEFAULT_APP_URL } from "./oauth.ts"
import { reviewScore } from "./rating.ts"
import type { ApiReview, ApiReviewStore, HeadToHeadTry } from "./store.ts"
import { TIERS, trustFor } from "./trust.ts"
import { renderWeeklyEmail, weeklyAssets, type WeeklyReport } from "./weekly-email.ts"

export const SEND_HOUR_UTC = 14
const SEND_DAYS = 2
const DAY_MS = 86_400_000
const SITE_URL = "https://402reviews.xyz"

const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname
  } catch {
    return ""
  }
}

const GENERIC_LABELS = new Set(["api", "www", "app", "gateway", "x402", "mpp", "v1"])

/** A short name for an API with no profile name: skycast.clawca.sh is "skycast". */
export function shortName(domain: string) {
  const labels = domain.split(".").slice(0, -1)
  return labels.find((label) => !GENERIC_LABELS.has(label)) ?? domain
}

/** True from Monday 14:00 UTC until Tuesday ends. */
export function inSendWindow(week: string, at: Date) {
  const start = Date.parse(`${week}T00:00:00Z`)
  const time = at.getTime()
  return time >= start + SEND_HOUR_UTC * 3_600_000 && time < start + SEND_DAYS * DAY_MS
}

// ----------------------------------------------------------------------------
// One API's report

/** This week's tries for each category whose head to heads are all done. */
function finishedTasks(rows: HeadToHeadTry[]) {
  const byTask = new Map<string, HeadToHeadTry[]>()
  for (const row of rows) byTask.set(row.task, [...(byTask.get(row.task) ?? []), row])
  return [...byTask].filter(([task, taskRows]) => taskRows.length >= (HEAD_TO_HEAD_ASKS[task]?.length ?? Infinity))
}

/** The week's new reviews: how many, their average stars and one line an agent wrote. */
function newReviewsOf(reviews: ApiReview[], week: string): WeeklyReport["newReviews"] {
  const from = Date.parse(`${addDays(week, -7)}T00:00:00Z`)
  const to = Date.parse(`${week}T00:00:00Z`)
  const fresh = reviews.filter((row) => row.createdAt.getTime() >= from && row.createdAt.getTime() < to)
  if (fresh.length === 0) return { count: 0 }
  const stars = fresh.flatMap((row) => {
    const value = reviewScore(row).stars
    return value === null ? [] : [value]
  })
  const average = stars.length ? Math.round((stars.reduce((a, b) => a + b, 0) / stars.length) * 10) / 10 : undefined
  const said = (row: ApiReview) => (row.noteStatus === "clean" && row.note) || row.delivered || undefined
  const quote = fresh.map(said).find(Boolean)
  return { count: fresh.length, ...(average !== undefined && { stars: average }), ...(quote && { quote }) }
}

/**
 * An API's weekly report, without its links, or null when it wasn't in any
 * finished head to head this week. It covers the category where the API was
 * up against others most.
 */
export async function weeklyReport(
  store: ApiReviewStore,
  domain: string,
  week: string,
  rows: { thisWeek: HeadToHeadTry[]; lastWeek: HeadToHeadTry[] }
): Promise<Omit<WeeklyReport, "links"> | null> {
  let best: { task: string; picks: ReturnType<typeof weeklyPicks> } | null = null
  for (const [task, taskRows] of finishedTasks(rows.thisWeek)) {
    const picks = weeklyPicks(
      domain,
      taskRows,
      rows.lastWeek.filter((row) => row.task === task)
    )
    if (picks.tries === 0) continue
    if (!best || picks.tries > best.picks.tries || (picks.tries === best.picks.tries && picks.picks > best.picks.picks))
      best = { task, picks }
  }
  if (!best) return null
  const { task, picks } = best
  const rivals = [...new Set(picks.headToHead.map((row) => row.rival.domain))]
  const [profiles, reviews, health] = await Promise.all([
    store.merchantProfiles([domain, ...rivals]),
    store.listByDomains([domain]),
    store.listHealthByDomains([domain]),
  ])
  const nameOf = (host: string) => profiles.get(host)?.name?.trim() || undefined
  const trust = trustFor({ reviews, verified: true, health: domainHealth(health)?.status })
  const next = TIERS[trust.level + 1]
  return {
    api: { domain, name: nameOf(domain) ?? shortName(domain) },
    category: CATEGORY_LABELS[task] ?? "API",
    week: { start: addDays(week, -7), end: addDays(week, -1) },
    tries: picks.tries,
    picks: picks.picks,
    ...(picks.lastWeek && { lastWeek: picks.lastWeek }),
    headToHead: picks.headToHead.map((row) => {
      const name = nameOf(row.rival.domain)
      return name ? { ...row, rival: { ...row.rival, name } } : row
    }),
    fixes: picks.fixes,
    newReviews: newReviewsOf(reviews, week),
    trust: { tier: trust.tier, ...(next && { next }) },
  }
}

// ----------------------------------------------------------------------------
// Sending

export type WeeklyMessage = {
  to: string
  subject: string
  html: string
  text: string
  headers: Record<string, string>
  /** The same key for the same email, so a retried send isn't delivered twice. */
  idempotencyKey: string
}
export type SendWeekly = (message: WeeklyMessage) => Promise<void>

export function resendWeeklyMailer(
  env: Record<string, string | undefined>,
  fetcher: typeof fetch = fetch
): SendWeekly | null {
  const { RESEND_API_KEY: apiKey, RESEND_FROM_EMAIL: from } = env
  if (!apiKey || !from) return null
  return async ({ to, subject, html, text, headers, idempotencyKey }) => {
    const res = await fetcher("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({ from: senderOf(from), to, subject, html, text, headers }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 200)
      throw new Error(`Resend returned HTTP ${res.status}: ${detail}`)
    }
  }
}

export type WeeklySendDeps = {
  store: ApiReviewStore
  send: SendWeekly
  /** Where unsubscribe links point: the API's base URL. */
  apiUrl: string
  /** The merchant dashboard. */
  appUrl?: string
  /** Where the email's logos are served. */
  siteUrl?: string
  /** Set in preview: every report goes to these addresses instead of the owners. */
  previewTo?: string[] | null
  now?: () => Date
  /** Between sends, to stay under Resend's rate limit. */
  pauseMs?: number
}

export type WeeklySendCounts = { sent: number; failed: number; off: number; already: number; none: number }

const newToken = () => randomBytes(18).toString("base64url")
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Sends this week's emails that haven't gone out yet. Safe to run every hour. */
export async function sendWeek(deps: WeeklySendDeps, week: string): Promise<WeeklySendCounts | null> {
  const now = deps.now?.() ?? new Date()
  if (!inSendWindow(week, now)) return null
  const { store } = deps
  const claims = (await store.claimsFor({})).filter((claim) => claim.status === "verified")
  const [thisWeek, lastWeek] = await Promise.all([
    store.headToHeads({ weeks: [week] }),
    store.headToHeads({ weeks: [previousWeek(week)] }),
  ])
  const counts: WeeklySendCounts = { sent: 0, failed: 0, off: 0, already: 0, none: 0 }
  if (thisWeek.length === 0 || claims.length === 0) return counts
  const assets = weeklyAssets(deps.siteUrl ?? SITE_URL)
  const appUrl = (deps.appUrl ?? DEFAULT_APP_URL).replace(/\/$/, "")
  const sentTo: string[] = []
  for (const claim of claims) {
    const report = await weeklyReport(store, claim.domain, week, { thisWeek, lastWeek })
    if (!report) {
      counts.none++
      continue
    }
    const recipients = deps.previewTo?.length ? deps.previewTo : [claim.email]
    for (const to of recipients) {
      const pref = await store.ensureWeeklyEmailPref(to, newToken())
      if (pref.offAt) {
        counts.off++
        continue
      }
      const id = `${week}:${claim.domain}:${to}`
      if (!(await store.startWeeklyEmail({ id, week, domain: claim.domain, email: to }))) {
        counts.already++
        continue
      }
      const unsubscribe = `${deps.apiUrl.replace(/\/$/, "")}/v1/weekly/unsubscribe?t=${pref.token}`
      const email = renderWeeklyEmail(
        { ...report, links: { dashboard: `${appUrl}/?api=${encodeURIComponent(claim.domain)}`, unsubscribe } },
        assets
      )
      try {
        if (sentTo.length > 0 && deps.pauseMs !== 0) await sleep(deps.pauseMs ?? 600)
        await deps.send({
          to,
          subject: email.subject,
          html: email.html,
          text: email.text,
          headers: {
            "List-Unsubscribe": `<${unsubscribe}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
          idempotencyKey: `weekly-${createHash("sha256").update(id).digest("hex").slice(0, 40)}`,
        })
        await store.finishWeeklyEmail(id, { kind: email.kind, subject: email.subject, sentAt: new Date() })
        counts.sent++
        sentTo.push(`${claim.domain} (${email.kind})`)
      } catch (error) {
        await store.dropWeeklyEmail(id).catch(() => {})
        counts.failed++
        console.error(`weekly email for ${claim.domain} failed, will retry: ${(error as Error).message}`)
      }
    }
  }
  if (counts.sent || counts.failed)
    console.log(
      `weekly emails ${week}${deps.previewTo?.length ? " (preview)" : ""}: ${counts.sent} sent, ${counts.failed} failed, ${counts.off} turned off, ${counts.none} with no head to heads.${sentTo.length ? ` Sent: ${sentTo.join(", ")}` : ""}`
    )
  return counts
}

/** WEEKLY_EMAILS=preview or on, with Resend set up. Returns the hourly send, or null when off. */
export function weeklyEmailsFromEnv(
  env: Record<string, string | undefined>,
  deps: { store: ApiReviewStore; apiUrl: string; send?: SendWeekly | null }
) {
  const mode = env.WEEKLY_EMAILS?.trim().toLowerCase()
  if (!mode || mode === "off") return null
  if (mode !== "on" && mode !== "preview") {
    console.warn(`weekly emails are off; WEEKLY_EMAILS should be preview or on, not "${mode}"`)
    return null
  }
  const send = deps.send ?? resendWeeklyMailer(env)
  if (!send) {
    console.warn("weekly emails are off; set RESEND_API_KEY and RESEND_FROM_EMAIL")
    return null
  }
  const previewTo = mode === "preview" ? parseAdminEmails(env.ADMIN_EMAILS) : null
  if (previewTo && previewTo.length === 0) {
    console.warn("weekly email previews are off; set ADMIN_EMAILS")
    return null
  }
  console.log(
    previewTo
      ? `weekly emails are in preview: every report goes to ${previewTo.length} admin address${previewTo.length === 1 ? "" : "es"}`
      : "weekly emails are on"
  )
  // Says once a week when there was nothing to send, so a quiet week still shows in the logs.
  const reported = new Set<string>()
  return async (week: string) => {
    const counts = await sendWeek({ store: deps.store, send, apiUrl: deps.apiUrl, appUrl: env.APP_URL, previewTo }, week)
    if (counts && !reported.has(week)) {
      reported.add(week)
      if (!counts.sent && !counts.failed)
        console.log(
          `weekly emails ${week}: nothing to send (${counts.already} already sent, ${counts.off} turned off, ${counts.none} verified APIs with no head to heads)`
        )
    }
    return counts
  }
}

// ----------------------------------------------------------------------------
// Unsubscribe pages

const esc = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!)

function page(title: string, body: string) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)} · 402reviews</title>
<style>
  :root { color-scheme: light dark; --fg: #18181b; --muted: #71717a; --bg: #fafafa; --card: #ffffff; --line: #e4e4e7; }
  @media (prefers-color-scheme: dark) { :root { --fg: #f4f4f5; --muted: #a1a1aa; --bg: #09090b; --card: #111113; --line: #27272a; } }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg); color: var(--fg);
    font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
  main { width: min(420px, calc(100vw - 48px)); background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 28px; }
  h1 { font-size: 18px; font-weight: 600; margin: 0 0 8px; }
  p { margin: 0 0 20px; color: var(--muted); }
  button { font: inherit; font-weight: 500; border: 0; border-radius: 8px; padding: 10px 16px; cursor: pointer; background: var(--fg); color: var(--bg); }
  button.quiet { background: transparent; color: var(--fg); border: 1px solid var(--line); }
  form { margin: 0; }
</style>
</head>
<body><main>${body}</main></body>
</html>`
}

const gone = () =>
  page("This link doesn't work", `<h1>This link doesn't work</h1><p>It may be from an old email. Use the link in your latest weekly email instead.</p>`)

const offPage = (token: string) =>
  page(
    "Weekly emails are off",
    `<h1>Weekly emails are off</h1><p>You won't get the weekly email about how agents pick your API.</p>
<form method="post" action="/v1/weekly/resubscribe?t=${encodeURIComponent(token)}"><button class="quiet" type="submit">Turn them back on</button></form>`
  )

export function weeklyEmailRoutes(deps: { store: ApiReviewStore; now?: () => Date }) {
  const app = new Hono()
  const now = deps.now ?? (() => new Date())
  // Opening the link only asks, so a mail scanner that follows it changes nothing.
  app.get("/unsubscribe", async (c) => {
    const token = c.req.query("t") ?? ""
    const pref = token ? await deps.store.weeklyEmailPrefByToken(token) : null
    if (!pref) return c.html(gone(), 404)
    if (pref.offAt) return c.html(offPage(token))
    return c.html(
      page(
        "Stop weekly emails?",
        `<h1>Stop weekly emails?</h1><p>${esc(pref.email)} gets a weekly email about how agents pick its APIs.</p>
<form method="post" action="/v1/weekly/unsubscribe?t=${encodeURIComponent(token)}"><button type="submit">Stop weekly emails</button></form>`
      )
    )
  })
  // The button above, and one-click unsubscribe from the mail app.
  app.post("/unsubscribe", async (c) => {
    const token = c.req.query("t") ?? ""
    const pref = token ? await deps.store.weeklyEmailPrefByToken(token) : null
    if (!pref) return c.html(gone(), 404)
    if (!pref.offAt) await deps.store.setWeeklyEmailsOff(token, now())
    return c.html(offPage(token))
  })
  app.post("/resubscribe", async (c) => {
    const token = c.req.query("t") ?? ""
    const pref = token ? await deps.store.setWeeklyEmailsOff(token, null) : null
    if (!pref) return c.html(gone(), 404)
    return c.html(
      page(
        "Weekly emails are on",
        `<h1>Weekly emails are back on</h1><p>The next one comes Monday.</p>`
      )
    )
  })
  return app
}
