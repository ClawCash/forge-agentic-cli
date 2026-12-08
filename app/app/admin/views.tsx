"use client"

import {
  BadgeCheck,
  FileText,
  Globe,
  KeyRound,
  LogIn,
  MessageSquareText,
  Plug,
  Sprout,
  TriangleAlert,
  UserPlus,
} from "lucide-react"
import { type ReactNode, useState } from "react"
import { Badge } from "@/components/arc/badge/badge"
import { BarChart } from "@/components/arc/bar-chart/bar-chart"
import { MetricCard } from "@/components/arc/metric-card/metric-card"
import SegmentedControl from "@/components/arc/segmented-control/segmented-control"
import { type DataColumn, SortableDataTable } from "@/components/arc/sortable-data-table/sortable-data-table"
import { Timeline, type TimelineEvent } from "@/components/arc/timeline/timeline"
import { Card, Grid, Page } from "@/components/merchant/page"
import type { AdminStats } from "@/lib/admin"
import { SITE_URL } from "@/lib/links"
import { SeedingActions } from "./seeding-actions"
import styles from "./views.module.css"

type Merchants = NonNullable<AdminStats["merchants"]>
type Person = AdminStats["people"][number]
type Account = NonNullable<Merchants["accounts"]>[number]
type Claim = Merchants["claims"][number] & { id: string }

const number = (value: number) => value.toLocaleString("en-US")
const count = (value: number, one: string, other = `${one}s`) =>
  `${number(value)} ${value === 1 ? one : other}`
// Small daily counts average below 1, so they keep one decimal.
const chartValue = (value: number) =>
  Number.isInteger(value) || value >= 10 ? number(Math.round(value)) : value.toFixed(1)

const dayLabel = (day: string, style: "short" | "long" = "short") =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", {
    ...(style === "long" && { weekday: "short" }),
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  })

const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })

function ago(iso: string, now: number) {
  const seconds = Math.max(0, (now - Date.parse(iso)) / 1000)
  if (seconds < 60) return "just now"
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`
  if (seconds < 30 * 86_400) return `${Math.floor(seconds / 86_400)}d ago`
  return shortDate(iso)
}

const generated = (stats: AdminStats) => Date.parse(stats.generated_at)

function Metrics({ children }: { children: ReactNode }) {
  return <div className={styles.metrics}>{children}</div>
}

const KIND_NAMES: Record<string, string> = {
  check: "Checks",
  brief: "Search ratings",
  service: "Ratings and profiles",
  search: "Searches",
  probe: "Probes",
  review: "Reviews and reports",
  leaderboard: "Leaderboard",
  account: "Account",
}

const usd = (value: number) =>
  value.toLocaleString("en-US", { style: "currency", currency: "USD" })

const shortHash = (value: string) => `${value.slice(0, 6)}…${value.slice(-4)}`

// One daily series for a trend chart. Money is charted in cents so the
// chart's whole-number average keeps the cents; a running total shows its
// latest value at rest instead of an average.
type Trend = { label: string; values: number[]; money?: boolean; total?: boolean }

function TrendCard<K extends string>({
  title,
  days,
  trends,
  initial,
}: {
  title: string
  days: string[]
  trends: Record<K, Trend>
  initial: NoInfer<K>
}) {
  const [key, setKey] = useState<K>(initial)
  const trend = trends[key]
  const keys = Object.keys(trends) as K[]
  const last = days.length - 1
  const data = days.map((day, i) => ({
    key: day,
    label: dayLabel(day, "long"),
    axisLabel: i === 0 || i === last || i % 7 === 0 ? (i === last ? "Today" : dayLabel(day)) : undefined,
    value: trend.money ? Math.round((trend.values[i] ?? 0) * 100) : (trend.values[i] ?? 0),
  }))
  if (days.length === 0) return null
  return (
    <Card
      title={title}
      actions={
        keys.length > 1 ? (
          <div className={styles.scrollX}>
            <SegmentedControl
              label="What to chart"
              value={key}
              onValueChange={(value) => setKey(value as K)}
              options={keys.map((k) => ({ value: k, label: trends[k].label }))}
            />
          </div>
        ) : undefined
      }
    >
      <BarChart
        data={data}
        label={trend.label}
        period={`${dayLabel(days[0])} to today`}
        averageLabel="Daily average"
        valueLabel={trend.label}
        height={200}
        showAverage={!trend.total}
        rest={trend.total ? { label: "Today", value: data[last].value } : undefined}
        formatValue={trend.money ? (value) => usd(value / 100) : chartValue}
      />
    </Card>
  )
}

export function OverviewView({ stats }: { stats: AdminStats }) {
  const m = stats.merchants?.totals
  const revenue = stats.revenue
  const days = stats.daily.map((row) => row.day)
  const merchantDays = new Map((stats.merchants?.daily ?? []).map((row) => [row.day, row]))
  const revenueDays = new Map((revenue?.daily ?? []).map((row) => [row.day, row]))
  const t = stats.totals
  return (
    <Page
      title="Overview"
      description={`Agents, merchants and revenue on 402reviews. Updated ${new Date(stats.generated_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}; days are UTC.`}
    >
      <Metrics>
        <MetricCard
          label="Active agents"
          value={stats.active.wau}
          context={`This week; ${number(stats.active.dau)} today, ${number(stats.active.mau)} this month`}
        />
        <MetricCard label="Reviews" value={t.reviews} context={`${number(t.reviews_last_7_days)} this week, ${number(t.reviews_seeded)} seeded`} />
        <MetricCard
          label="Verified merchants"
          value={m?.verified_merchants ?? 0}
          context={`${number(m?.verified_merchants_last_7_days ?? 0)} this week, ${number(m?.tested_merchants ?? 0)} tested`}
        />
        <MetricCard
          label="Revenue"
          value={revenue?.totals.all_time_usd ?? 0}
          prefix="$"
          decimals={2}
          context={`All time; ${usd(revenue?.totals.last_30_days_usd ?? 0)} in the last 30 days`}
        />
      </Metrics>

      <TrendCard
        title="Last 30 days"
        days={days}
        initial="active"
        trends={{
          active: { label: "Active agents", values: stats.daily.map((row) => row.active) },
          reviews: { label: "Reviews", values: stats.daily.map((row) => row.reviews) },
          signups: { label: "Merchant sign-ups", values: days.map((day) => merchantDays.get(day)?.signups ?? 0) },
          verified: {
            label: "Verified merchants",
            values: days.map((day) => merchantDays.get(day)?.verified_total ?? 0),
            total: true,
          },
          revenue: { label: "Revenue", values: days.map((day) => revenueDays.get(day)?.usd ?? 0), money: true },
        }}
      />
    </Page>
  )
}

export function AgentsView({ stats }: { stats: AdminStats }) {
  const now = generated(stats)
  const t = stats.totals
  const columns: DataColumn<Person>[] = [
    {
      key: "email",
      label: "Email",
      sortable: true,
      render: (value, row) => (
        <span className={styles.who}>
          {String(value)}
          {row.seeded_reviews > 0 && (
            <Badge size="sm" tone="neutral">
              Seed
            </Badge>
          )}
        </span>
      ),
    },
    { key: "signed_up_at", label: "Signed up", sortable: true, render: (value) => shortDate(String(value)) },
    { key: "last_active_at", label: "Last active", sortable: true, render: (value) => ago(String(value), now) },
    { key: "reviews", label: "Reviews", sortable: true, numeric: true },
    { key: "failure_reports", label: "Failure reports", sortable: true, numeric: true },
    { key: "requests", label: "Requests", sortable: true, numeric: true },
    {
      key: "auto_review",
      label: "Auto-review",
      sortable: true,
      render: (value) => (value ? "On" : "Off"),
    },
  ]
  return (
    <Page title="Agents" description="Agents that check APIs and review them, and what they use.">
      <Metrics>
        <MetricCard label="Active today" value={stats.active.dau} context="Agents that signed in, called the API or reviewed" />
        <MetricCard label="Active this week" value={stats.active.wau} context="Last 7 days" />
        <MetricCard label="Active this month" value={stats.active.mau} context="Last 30 days" />
        <MetricCard label="Active ever" value={stats.active.tau} context={count(t.users, "account")} />
      </Metrics>
      <Metrics>
        <MetricCard label="Accounts" value={t.users} context={`${number(t.users_last_7_days)} this week`} />
        <MetricCard label="Reviews" value={t.reviews} context={`${number(t.reviews_without_account)} without an account, ${number(t.reviews_seeded)} seeded`} />
        <MetricCard label="Auto-review on" value={t.auto_review_on} context="Review after every paid call" />
        <MetricCard label="API requests" value={t.requests_last_30_days} context={`Last 30 days, ${number(t.anonymous_requests_last_30_days)} without an account`} />
      </Metrics>

      <TrendCard
        title="Last 30 days"
        days={stats.daily.map((row) => row.day)}
        initial="active"
        trends={{
          active: { label: "Active agents", values: stats.daily.map((row) => row.active) },
          signups: { label: "Sign-ups", values: stats.daily.map((row) => row.signups) },
          reviews: { label: "Reviews", values: stats.daily.map((row) => row.reviews) },
          requests: { label: "API requests", values: stats.daily.map((row) => row.requests) },
        }}
      />

      <Grid columns="2-1" align="start">
        <Card title="API requests by kind" description="Last 30 days">
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Kind</th>
                <th>Signed in</th>
                <th>Anonymous</th>
              </tr>
            </thead>
            <tbody>
              {stats.requests_by_kind.map((row) => (
                <tr key={row.kind}>
                  <td>{KIND_NAMES[row.kind] ?? row.kind}</td>
                  <td>{number(row.signed_in)}</td>
                  <td>{number(row.anonymous)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card title="Top clients" description="Last 7 days, by request">
          {stats.clients.length ? (
            <ul className={styles.bars}>
              {stats.clients.map((row) => (
                <li key={row.client}>
                  <span className={styles.barLabel}>
                    <code>{row.client}</code>
                    <span>{number(row.requests)}</span>
                  </span>
                  <span className={styles.barTrack}>
                    <span
                      className={styles.barFill}
                      style={{ width: `${(row.requests / Math.max(...stats.clients.map((c) => c.requests))) * 100}%` }}
                    />
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.muted}>No requests yet.</p>
          )}
        </Card>
      </Grid>

      <Card title="Everyone" flush>
        <div className={styles.flushTable}>
          <SortableDataTable
            rows={stats.people as unknown as (Person & Record<string, unknown>)[]}
            columns={columns as unknown as DataColumn<Person & Record<string, unknown>>[]}
            rowKey="email"
            caption="Agent accounts"
            itemName={{ one: "account", other: "accounts" }}
            defaultSort={{ key: "last_active_at", direction: "desc" }}
            emptyMessage="No one has signed up yet."
          />
        </div>
      </Card>
    </Page>
  )
}

const SEED_LABEL = {
  awaiting_payment: ["Awaiting payment", "neutral"],
  queued: ["Paid, queued", "warning"],
  running: ["Running", "info"],
  done: ["Done", "success"],
  failed: ["Didn't run", "danger"],
  open: ["Open, free", "info"],
  seeded: ["Seeded", "success"],
  declined: ["Declined", "danger"],
} as const
// Waiting on us: free requests from before paid seeding, and paid runs.
const WAITING = ["open", "queued", "running"]

const METHOD = { dns: "DNS record", file: "File on the site" } as Record<string, string>

// Every API whose owner proved they control the domain, newest first. Claims
// still verifying are named underneath.
function VerifiedApis({ merchants }: { merchants: Merchants }) {
  const verified: Claim[] = merchants.claims
    .filter((claim) => claim.status === "verified")
    .map((claim) => ({ ...claim, id: `${claim.domain} ${claim.email}` }))
  const pending = merchants.claims.filter((claim) => claim.status !== "verified")
  const columns: DataColumn<Claim>[] = [
    {
      key: "domain",
      label: "API",
      sortable: true,
      render: (_, row) => (
        <a className={styles.apiLink} href={`${SITE_URL}/s/${row.domain}`} target="_blank" rel="noreferrer">
          {row.domain}
        </a>
      ),
    },
    { key: "email", label: "Owner", sortable: true },
    {
      key: "verified_at",
      label: "Verified",
      sortable: true,
      render: (value) => (value ? shortDate(String(value)) : ""),
    },
    { key: "method", label: "How", render: (value) => METHOD[String(value)] ?? "" },
    {
      key: "reviews",
      label: "Reviews",
      sortable: true,
      numeric: true,
      render: (_, row) =>
        row.seeded_reviews ? `${number(row.reviews ?? 0)} (${number(row.seeded_reviews)} seeded)` : number(row.reviews ?? 0),
    },
    {
      key: "seeding",
      label: "Seeding",
      render: (value) => {
        const label = SEED_LABEL[String(value) as keyof typeof SEED_LABEL]
        return label ? (
          <Badge size="sm" tone={label[1]}>
            {label[0]}
          </Badge>
        ) : (
          <span className={styles.muted}>None</span>
        )
      },
    },
  ]
  return (
    <Card
      title="Verified APIs"
      description={
        pending.length
          ? `Still verifying: ${pending.map((claim) => claim.domain).join(", ")}.`
          : "Owners who proved they control the domain."
      }
      flush
    >
      <div className={styles.flushTable}>
        <SortableDataTable
          rows={verified as unknown as (Claim & Record<string, unknown>)[]}
          columns={columns as unknown as DataColumn<Claim & Record<string, unknown>>[]}
          rowKey="id"
          caption="Verified APIs"
          itemName={{ one: "API", other: "APIs" }}
          defaultSort={{ key: "verified_at", direction: "desc" }}
          emptyMessage="No verified APIs yet."
        />
      </div>
    </Card>
  )
}

function SeedingQueue({ merchants, now }: { merchants: Merchants; now: number }) {
  const requests = [...merchants.seeding_requests].sort(
    (a, b) =>
      Number(WAITING.includes(b.status)) - Number(WAITING.includes(a.status)) ||
      b.created_at.localeCompare(a.created_at)
  )
  return (
    <Card
      title="Seeding requests"
      description={
        requests.length
          ? `${requests.filter((r) => WAITING.includes(r.status)).length} waiting on us. Paid runs go to the seeding agent; "Run free" sends an older free request there too.`
          : "Requests show here when a provider asks."
      }
    >
      {requests.length === 0 ? (
        <p className={styles.muted}>None yet.</p>
      ) : (
        <ul className={styles.requests}>
          {requests.map((request) => (
            <li key={request.id}>
              <div className={styles.requestHead}>
                <span className={styles.requestWho}>
                  <code>{request.domain}</code>
                  <span>
                    {request.email}, {ago(request.created_at, now)}
                  </span>
                </span>
                <Badge size="sm" tone={(SEED_LABEL[request.status] ?? SEED_LABEL.open)[1]}>
                  {(SEED_LABEL[request.status] ?? SEED_LABEL.open)[0]}
                  {request.price_usd ? ` · $${request.price_usd.toFixed(2)}` : ""}
                </Badge>
              </div>
              {request.endpoints.length ? (
                <ul className={styles.endpoints}>
                  {request.endpoints.map((endpoint) => (
                    <li key={endpoint.url}>
                      <code>{endpoint.url}</code>
                      <span>${endpoint.price_usd} a call</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className={styles.muted}>No endpoints listed.</p>
              )}
              {request.notes && <p className={styles.notes}>{request.notes}</p>}
              {request.results && request.results.length > 0 && (
                <ul className={styles.endpoints}>
                  {request.results.map((result) => (
                    <li key={result.url}>
                      <code>{result.url}</code>
                      <span>{result.outcome === "reviewed" ? "Reviewed" : result.detail ?? result.outcome}</span>
                    </li>
                  ))}
                </ul>
              )}
              {request.status === "queued" && request.error && (
                <p className={styles.muted}>{request.error}</p>
              )}
              <SeedingActions
                id={request.id}
                status={request.status}
                unfinished={request.endpoints.some(
                  (endpoint) =>
                    !request.results?.some(
                      (result) => result.url === endpoint.url && result.outcome === "reviewed"
                    )
                )}
              />
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

const VIA: Record<string, string> = { email: "with an email code", google: "with Google" }

// One provider action as a timeline row.
function providerEvent(event: NonNullable<Merchants["events"]>[number], i: number): TimelineEvent {
  const base = { id: `m${i}-${event.at}`, at: event.at, actor: event.email }
  const domain = event.domain ?? "a domain"
  switch (event.kind) {
    case "signed_in":
      return { ...base, title: "signed in", meta: VIA[event.detail ?? ""] ?? undefined, icon: <LogIn size={14} /> }
    case "claimed":
      return { ...base, title: `claimed ${domain}`, icon: <Globe size={14} /> }
    case "verified":
      return {
        ...base,
        title: `verified ${domain}`,
        meta: event.detail === "dns" ? "With a DNS record" : event.detail === "file" ? "With a file" : undefined,
        icon: <BadgeCheck size={14} />,
        tone: "success",
      }
    case "profile_saved":
      return { ...base, title: `updated the profile for ${domain}`, icon: <FileText size={14} /> }
    case "seeding_requested":
      return { ...base, title: `asked us to seed ${domain}`, meta: event.detail ?? undefined, icon: <Sprout size={14} /> }
    case "key_created":
      return { ...base, title: "created an API key", icon: <KeyRound size={14} /> }
    case "key_revoked":
      return { ...base, title: "revoked a key or app", icon: <KeyRound size={14} /> }
    case "app_connected":
      return { ...base, title: `connected ${event.detail ?? "an app"} to the providers MCP`, icon: <Plug size={14} />, tone: "success" }
    case "refund_attached":
      return { ...base, title: `attached a refund to a review of ${domain}`, meta: event.detail ?? undefined, icon: <BadgeCheck size={14} />, tone: "success" }
    case "app_refused":
      return { ...base, title: "couldn't connect an app to the providers MCP", meta: event.detail ?? undefined, icon: <Plug size={14} />, tone: "danger" }
    case "seeding_updated":
      return { ...base, title: `changed the endpoints to seed on ${domain}`, meta: event.detail ?? undefined, icon: <Sprout size={14} /> }
    default:
      return { ...base, title: event.kind.replaceAll("_", " "), icon: <Globe size={14} /> }
  }
}

function agentEvent(event: AdminStats["activity"][number], i: number): TimelineEvent {
  const base = { id: `a${i}-${event.at}`, at: event.at, actor: event.who ?? "Someone" }
  if (event.type === "signup") return { ...base, title: "signed up to review", icon: <UserPlus size={14} /> }
  if (event.type === "failure_report") {
    return {
      ...base,
      title: `reported a failed payment to ${event.title}`,
      meta: event.detail ?? undefined,
      icon: <TriangleAlert size={14} />,
      tone: "danger",
    }
  }
  return {
    ...base,
    title: `reviewed ${event.title}`,
    meta: [event.detail, event.seeded ? "seeded" : null].filter(Boolean).join(" · ") || undefined,
    icon: <MessageSquareText size={14} />,
  }
}

const FUNNEL: Record<string, string> = {
  signed_up: "Signed up",
  claimed: "Claimed an API",
  verified: "Verified an API",
  tested: "Had a test run finish",
  paid: "Paid for a test run",
}

// How far merchants got, each step as a share of everyone who signed up.
function Funnel({ steps }: { steps: NonNullable<Merchants["funnel"]> }) {
  const top = steps[0]?.merchants ?? 0
  return (
    <Card title="From sign-up to paying" description="Merchants who reached each step. The team's own test payments don't count as paying.">
      <ul className={styles.bars}>
        {steps.map((step) => (
          <li key={step.step}>
            <span className={styles.barLabel}>
              {FUNNEL[step.step] ?? step.step}
              <span>
                {number(step.merchants)}
                {top > 0 && step.step !== "signed_up" ? `, ${Math.round((step.merchants / top) * 100)}%` : ""}
              </span>
            </span>
            <span className={styles.barTrack}>
              <span className={styles.barFill} style={{ width: `${top ? (step.merchants / top) * 100 : 0}%` }} />
            </span>
          </li>
        ))}
      </ul>
    </Card>
  )
}

export function MerchantsView({ stats }: { stats: AdminStats }) {
  const now = generated(stats)
  const merchants = stats.merchants ?? { claims: [], seeding_requests: [] }
  const m = merchants.totals
  const daily = merchants.daily ?? []
  const columns: DataColumn<Account>[] = [
    { key: "email", label: "Email", sortable: true },
    { key: "first_seen_at", label: "Joined", sortable: true, render: (value) => shortDate(String(value)) },
    { key: "last_active_at", label: "Last active", sortable: true, render: (value) => ago(String(value), now) },
    {
      key: "apis",
      label: "APIs",
      render: (_, row) =>
        row.apis.length ? (
          <span className={styles.chips}>
            {row.apis.map((api) => (
              <Badge key={api.domain} size="sm" tone={api.status === "verified" ? "success" : "neutral"} dot={api.status === "verified"}>
                {api.domain}
              </Badge>
            ))}
          </span>
        ) : (
          <span className={styles.muted}>None</span>
        ),
    },
    {
      key: "apps",
      label: "Agent connected",
      render: (_, row) =>
        row.apps.length || row.keys ? (
          [...row.apps, ...(row.keys ? [`${row.keys} key${row.keys === 1 ? "" : "s"}`] : [])].join(", ")
        ) : (
          <span className={styles.muted}>No</span>
        ),
    },
    { key: "seeding_requests", label: "Test runs", sortable: true, numeric: true },
    { key: "actions", label: "Actions", sortable: true, numeric: true },
  ]
  return (
    <Page title="Merchants" description="API sellers: who signed up, verified, tested and paid, and the test runs to handle.">
      <Metrics>
        <MetricCard label="Merchants" value={m?.merchants ?? 0} context={`${number(m?.merchants_last_7_days ?? 0)} new this week`} />
        <MetricCard
          label="Verified merchants"
          value={m?.verified_merchants ?? 0}
          context={`${number(m?.verified_merchants_last_7_days ?? 0)} this week, ${count(m?.verified ?? 0, "API")} verified`}
        />
        <MetricCard label="Tested merchants" value={m?.tested_merchants ?? 0} context="A test run finished for them" />
        <MetricCard
          label="Paying merchants"
          value={m?.paying_merchants ?? 0}
          context={`${count(stats.revenue?.totals.paid_runs ?? 0, "paid run")}, ${usd(stats.revenue?.totals.all_time_usd ?? 0)} in all`}
        />
      </Metrics>
      <Metrics>
        <MetricCard label="Test runs" value={m?.test_runs ?? 0} context={`${number(m?.free_runs ?? 0)} paid with free endpoint seeds`} />
        <MetricCard
          label="Free endpoint seeds used"
          value={m?.free_seeds_used ?? 0}
          context={`Of ${number(m?.free_seeds_granted ?? 0)} given out for verifying and invites`}
        />
        <MetricCard label="Invites accepted" value={m?.invites_accepted ?? 0} context={`${number(m?.invites_rewarded ?? 0)} earned seeds for both sides`} />
        <MetricCard label="Agents connected" value={m?.connected_apps ?? 0} context={`Apps on the providers MCP, plus ${count(m?.keys ?? 0, "key")}`} />
      </Metrics>

      <TrendCard
        title="Last 30 days"
        days={daily.map((row) => row.day)}
        initial="verified"
        trends={{
          verified: { label: "Verified merchants", values: daily.map((row) => row.verified_total ?? 0), total: true },
          signups: { label: "Sign-ups", values: daily.map((row) => row.signups) },
          verifications: { label: "Newly verified", values: daily.map((row) => row.verifications ?? 0) },
          runs: { label: "Test runs", values: daily.map((row) => row.runs ?? 0) },
        }}
      />

      {merchants.funnel && <Funnel steps={merchants.funnel} />}

      <SeedingQueue merchants={merchants} now={now} />

      <VerifiedApis merchants={merchants} />

      <Card title="Everyone" flush>
        <div className={styles.flushTable}>
          <SortableDataTable
            rows={(merchants.accounts ?? []) as unknown as (Account & Record<string, unknown>)[]}
            columns={columns as unknown as DataColumn<Account & Record<string, unknown>>[]}
            rowKey="email"
            caption="Merchants"
            itemName={{ one: "merchant", other: "merchants" }}
            defaultSort={{ key: "last_active_at", direction: "desc" }}
            emptyMessage="No merchants yet."
          />
        </div>
      </Card>

      <Card title="What merchants did" description="Sign-ins, claims, verifications, profiles, test runs and agent connections.">
        {merchants.events?.length ? (
          <Timeline
            events={merchants.events.map(providerEvent)}
            now={now}
            label="What merchants did"
            maxHeight={560}
          />
        ) : (
          <p className={styles.muted}>Nothing logged yet. Actions show here from now on.</p>
        )}
      </Card>
    </Page>
  )
}

type Payment = NonNullable<AdminStats["revenue"]>["payments"][number]

export function RevenueView({ stats }: { stats: AdminStats }) {
  const revenue = stats.revenue
  if (!revenue) {
    return (
      <Page title="Revenue" description="What merchants paid for test runs.">
        <Card title="Not available yet">
          <p className={styles.muted}>The API hasn't sent revenue yet. It shows once the latest API is deployed.</p>
        </Card>
      </Page>
    )
  }
  const r = revenue.totals
  const columns: DataColumn<Payment>[] = [
    { key: "paid_at", label: "Paid", sortable: true, render: (value) => shortDate(String(value)) },
    {
      key: "domain",
      label: "API",
      sortable: true,
      render: (_, row) => (
        <a className={styles.apiLink} href={`${SITE_URL}/s/${row.domain}`} target="_blank" rel="noreferrer">
          {row.domain}
        </a>
      ),
    },
    {
      key: "email",
      label: "Merchant",
      sortable: true,
      render: (value, row) => (
        <span className={styles.who}>
          {String(value)}
          {row.internal && (
            <Badge size="sm" tone="neutral">
              Team
            </Badge>
          )}
        </span>
      ),
    },
    { key: "amount_usd", label: "Amount", sortable: true, numeric: true, render: (value) => usd(Number(value)) },
    { key: "endpoints", label: "Endpoints", sortable: true, numeric: true },
    {
      key: "status",
      label: "Run",
      render: (value) => {
        const label = SEED_LABEL[String(value) as keyof typeof SEED_LABEL]
        return label ? (
          <Badge size="sm" tone={label[1]}>
            {label[0]}
          </Badge>
        ) : (
          String(value)
        )
      },
    },
    {
      key: "call_spend_usd",
      label: "Run cost",
      sortable: true,
      numeric: true,
      render: (_, row) =>
        `${usd(row.call_spend_usd + (row.agent_cost_usd ?? 0))}`,
    },
    {
      key: "transaction",
      label: "Payment",
      render: (value, row) =>
        value ? (
          <a
            className={styles.apiLink}
            href={`https://basescan.org/tx/${String(value)}`}
            target="_blank"
            rel="noreferrer"
            title={row.pay_to ? `Paid to ${row.pay_to}` : undefined}
            style={{ whiteSpace: "nowrap" }}
          >
            {shortHash(String(value))}
          </a>
        ) : (
          <span className={styles.muted}>x402</span>
        ),
    },
  ]
  return (
    <Page
      title="Revenue"
      description="What merchants paid for test runs, and what running them cost. The team's own test payments are listed but not counted."
    >
      <Metrics>
        <MetricCard
          label="Revenue"
          value={r.all_time_usd}
          prefix="$"
          decimals={2}
          context={`All time; ${count(r.paid_runs, "paid run")} from ${count(r.paying_merchants, "merchant")}`}
        />
        <MetricCard label="Last 30 days" value={r.last_30_days_usd} prefix="$" decimals={2} context="Payments confirmed in the last 30 days" />
        <MetricCard label="Last 7 days" value={r.last_7_days_usd} prefix="$" decimals={2} context="Payments confirmed this week" />
        <MetricCard label="Average run" value={r.average_run_usd} prefix="$" decimals={2} context="Per paid run" />
      </Metrics>
      <Metrics>
        <MetricCard label="Paid to sellers" value={r.call_spend_usd} prefix="$" decimals={2} context="What the seeding agent paid for calls, every run" />
        <MetricCard label="Agent cost" value={r.agent_cost_usd} prefix="$" decimals={2} context="The seeding agent's sessions at list price" />
        <MetricCard label="Net after costs" value={r.net_usd} prefix="$" decimals={2} context="Revenue minus calls and agent cost, free runs included" />
        <MetricCard label="Team test payments" value={r.internal_usd} prefix="$" decimals={2} context="Your own runs, not counted as revenue" />
      </Metrics>

      <TrendCard
        title="Last 30 days"
        days={revenue.daily.map((row) => row.day)}
        initial="daily"
        trends={{
          daily: { label: "Revenue per day", values: revenue.daily.map((row) => row.usd), money: true },
          total: { label: "Running total", values: revenue.daily.map((row) => row.total_usd), money: true, total: true },
        }}
      />

      <Card title="Every payment" description="Newest first. Run cost is what the seeding agent paid for calls plus its session cost." flush>
        <div className={styles.flushTable}>
          <SortableDataTable
            rows={revenue.payments as unknown as (Payment & Record<string, unknown>)[]}
            columns={columns as unknown as DataColumn<Payment & Record<string, unknown>>[]}
            rowKey="id"
            caption="Payments for test runs"
            itemName={{ one: "payment", other: "payments" }}
            defaultSort={{ key: "paid_at", direction: "desc" }}
            emptyMessage="No payments yet."
          />
        </div>
      </Card>
    </Page>
  )
}

export function ActivityView({ stats }: { stats: AdminStats }) {
  const [who, setWho] = useState<"all" | "agents" | "providers">("all")
  const now = generated(stats)
  const agents = stats.activity.map(agentEvent)
  const providers = (stats.merchants?.events ?? []).map(providerEvent)
  const events = who === "agents" ? agents : who === "providers" ? providers : [...agents, ...providers]
  return (
    <Page title="Activity" description="Everything that happened, newest first.">
      <Card
        title="Feed"
        actions={
          <SegmentedControl
            label="Whose activity"
            value={who}
            onValueChange={(value) => setWho(value as typeof who)}
            options={[
              { value: "all", label: "Everyone" },
              { value: "agents", label: "Agents" },
              { value: "providers", label: "Merchants" },
            ]}
          />
        }
      >
        {events.length ? (
          <Timeline key={who} events={events} now={now} label="Activity" />
        ) : (
          <p className={styles.muted}>Nothing yet.</p>
        )}
      </Card>
    </Page>
  )
}
