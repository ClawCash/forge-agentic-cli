"use client"

import { ArrowRight, Check, Swords } from "lucide-react"
import { Fragment, type ReactNode } from "react"
import { Alert } from "@/components/arc/alert/alert"
import { Badge } from "@/components/arc/badge/badge"
import { EmptyState } from "@/components/arc/empty-state/empty-state"
import { LinkButton } from "@/components/merchant/link-button"
import { Card, Grid, Page } from "@/components/merchant/page"
import type { Claim, HeadToHeadData, HeadToHeadEndpoint } from "@/lib/merchant"
import { apiMeta, apiTabs, apiTitle, modelName, publicLink, Stat } from "./views"
import styles from "./head-to-head-view.module.css"

type Ran = Extract<HeadToHeadData, { week: string }>

const monday = (week: string) =>
  new Date(`${week}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })

/** Backticks in fix text mark code. */
function withCode(text: string) {
  return text.split(/`([^`]+)`/).map((part, i) =>
    i % 2 ? <code key={i}>{part}</code> : <Fragment key={i}>{part}</Fragment>
  )
}

const nameOf = (endpoint: Pick<HeadToHeadEndpoint, "domain" | "name">) => endpoint.name || endpoint.domain

/** One square per ask: filled where agents picked this API. */
function Squares({ picks, tries, label }: { picks: number; tries: number; label: string }) {
  return (
    <div className={styles.squares} role="img" aria-label={label}>
      {Array.from({ length: tries }, (_, i) => (
        <span key={i} data-picked={i < picks || undefined} />
      ))}
    </div>
  )
}

// Where each kind of fix gets made.
function fixAction(domain: string, code: string | undefined) {
  const base = `?api=${encodeURIComponent(domain)}`
  if (code === "no_reviews" || code === "not_for_task")
    return { href: `${base}&tab=seeding`, label: "Get it reviewed" }
  if (code === "poor_reviews" || code === "overstated" || code === "slower" || code === "down")
    return { href: "?view=connect", label: "Fix with your agent" }
  return null
}

function Asks({ data, short }: { data: Ran; short: string }) {
  return (
    <Card
      title="Every ask"
      description={`Each one, what the agent paid for first and why. Your API was one of ${data.others + 1} ${data.category}s it could choose.`}
      flush
    >
      <ol className={styles.asks}>
        {data.asks.map((ask) => {
          const won = !!ask.pick?.mine
          return (
            <li key={ask.id} className={styles.ask}>
              <div className={styles.askHead}>
                <p className={styles.askText}>{ask.ask}</p>
                {won ? (
                  <Badge tone="success" size="sm" icon={<Check size={12} strokeWidth={2} aria-hidden="true" />}>
                    Picked {short}
                  </Badge>
                ) : ask.pick ? (
                  <Badge size="sm">Picked {nameOf(ask.pick)}</Badge>
                ) : (
                  <Badge size="sm">Picked none</Badge>
                )}
              </div>
              <dl className={styles.askFacts}>
                <div>
                  <dt>{won ? "Why you" : "Why it"}</dt>
                  <dd>“{ask.reason}”</dd>
                </div>
                {ask.passed_over_you && (
                  <div>
                    <dt>Why not you</dt>
                    <dd>
                      “{ask.passed_over_you.why}” <span className={styles.path}>{ask.passed_over_you.path}</span>
                    </dd>
                  </div>
                )}
                {ask.runner_up && (
                  <div>
                    <dt>Second choice</dt>
                    <dd>{ask.runner_up.mine ? `You, with ${ask.runner_up.path}` : nameOf(ask.runner_up)}</dd>
                  </div>
                )}
              </dl>
            </li>
          )
        })}
      </ol>
    </Card>
  )
}

function Fixes({ data, domain }: { data: Ran; domain: string }) {
  if (data.fixes.length === 0) return null
  return (
    <Card title={data.fixes.length === 1 ? "Win this back" : "Win these back"} description="What cost you picks, biggest first.">
      <ol className={styles.fixes}>
        {data.fixes.map((fix, i) => {
          const action = fixAction(domain, fix.code)
          return (
            <li key={fix.title}>
              <span className={styles.fixNumber}>{i + 1}</span>
              <div className={styles.fixBody}>
                <div className={styles.fixHead}>
                  <strong>{withCode(fix.title)}</strong>
                  <span className={styles.lost}>Lost you {fix.lost}</span>
                </div>
                <p>{fix.detail}</p>
                {action && (
                  <LinkButton href={action.href} variant="secondary" size="sm" className={styles.fixAction}>
                    {action.label}
                    <ArrowRight size={14} strokeWidth={1.75} aria-hidden="true" />
                  </LinkButton>
                )}
              </div>
            </li>
          )
        })}
      </ol>
    </Card>
  )
}

function Matchups({ data, short }: { data: Ran; short: string }) {
  if (data.head_to_head.length === 0) return null
  return (
    <Card title="Head to head" description="Who agents chose between you and each rival.">
      <ul className={styles.matchups}>
        {data.head_to_head.map((row) => {
          const rival = row.rival.name || row.rival.domain
          return (
            <li key={`${row.side}:${row.rival.domain}`}>
              <div className={styles.matchupHead}>
                <span>
                  {row.side === "won" ? (
                    <>
                      <strong>{short}</strong> over {rival}
                    </>
                  ) : (
                    <>
                      <strong>{rival}</strong> over you
                    </>
                  )}
                </span>
                <Badge tone={row.side === "won" ? "success" : "neutral"} size="sm">
                  {row.count}×
                </Badge>
              </div>
              <p>“{row.reason}”</p>
            </li>
          )
        })}
      </ul>
    </Card>
  )
}

function History({ data }: { data: Ran }) {
  if (data.history.length < 2) return null
  return (
    <Card title="Past weeks">
      <ul className={styles.history}>
        {[...data.history].reverse().map((week) => (
          <li key={week.week}>
            <span>{monday(week.week)}</span>
            <Squares picks={week.picks} tries={week.tries} label={`${week.picks} of ${week.tries}`} />
            <span className={styles.historyCount}>
              {week.picks} of {week.tries}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  )
}

function HowItWorks({ data, domain }: { data: Ran; domain: string }) {
  const agent = data.model ? modelName(data.model) : "An agent"
  return (
    <Card title="How it works">
      <p className={styles.note}>
        Every Monday {agent} gets {data.tries} everyday tasks that need a {data.category}, and every {data.category} with
        reviews on 402reviews, shown the way agents see them when they check before paying. It picks the one it would pay
        for first. Nothing is paid.
      </p>
      <p className={styles.note}>
        Only endpoints reviewed for {data.category.replace(/ API$/, "")} tasks take part. Yours this week:{" "}
        {data.in_play.map((path, i) => (
          <Fragment key={path}>
            {i > 0 && ", "}
            <code>{path}</code>
          </Fragment>
        ))}
        . To enter another,{" "}
        <a href={`?api=${encodeURIComponent(domain)}&tab=seeding`} className={styles.link}>
          get it reviewed
        </a>
        .
      </p>
    </Card>
  )
}

export function HeadToHeadView({
  claim,
  data,
  publicUrl,
}: {
  claim: Claim
  data: HeadToHeadData | null
  publicUrl: string
}) {
  const shell = (children: ReactNode) => (
    <Page title={apiTitle(claim)} description={apiMeta(claim)} actions={publicLink(publicUrl)} tabs={apiTabs(claim, "head-to-head")}>
      {children}
    </Page>
  )
  if (!data)
    return shell(
      <Alert tone="danger" title="Couldn't load head to heads">
        Reload to try again.
      </Alert>
    )
  if (data.week === null)
    return shell(
      <Card>
        <EmptyState
          icon={<Swords size={20} strokeWidth={1.75} aria-hidden="true" />}
          title="No head to heads yet"
          description="Every Monday an agent gets ten everyday tasks for a category and every API reviewed for it, and picks the one it would pay for first. Your API joins once one of its endpoints has a review in a category we run."
          action={
            <LinkButton href={`?api=${encodeURIComponent(claim.domain)}&tab=seeding`} variant="secondary">
              Get an endpoint reviewed
            </LinkButton>
          }
        />
      </Card>
    )

  const short = claim.profile?.name || "you"
  const last = data.last_week
  const before = last && last.tries > 0 ? Math.round((last.picks / last.tries) * data.tries) : null
  const change = before === null ? null : data.picks - before
  return shell(
    <>
      <div className={styles.stats}>
        <Stat
          label="Agents picked you"
          value={data.picks}
          suffix={`\u00a0of ${data.tries}`}
          context={`${data.category[0].toUpperCase()}${data.category.slice(1)} tasks, Monday ${monday(data.week)}`}
          empty="Never"
        />
        <Stat
          label="Last week"
          value={last ? last.picks : null}
          suffix={last ? `\u00a0of ${last.tries}` : undefined}
          context={
            change === null
              ? "Next Monday shows how you moved"
              : change === 0
                ? "Same as this week"
                : `You're ${change > 0 ? "up" : "down"} ${Math.abs(change)} since`
          }
          empty="First week"
        />
        <Stat label="Up against" value={data.others} context={`Other ${data.category}s agents could pick`} empty="None" />
        <Stat
          label="Fixes"
          value={data.fixes.length}
          context={data.fixes.length ? "Ways to win picks back" : "Nothing cost you picks"}
          empty="None"
        />
      </div>
      <Card className={styles.strip}>
        <Squares picks={data.picks} tries={data.tries} label={`Picked ${data.picks} of ${data.tries} times`} />
        <div className={styles.legend}>
          <span>
            <i data-picked /> You
          </span>
          <span>
            <i /> Another {data.category}
          </span>
        </div>
      </Card>
      <Grid columns="2-1" align="start">
        <Asks data={data} short={short} />
        <div className={styles.column}>
          <Fixes data={data} domain={claim.domain} />
          <Matchups data={data} short={short === "you" ? "You" : short} />
          <History data={data} />
          <HowItWorks data={data} domain={claim.domain} />
        </div>
      </Grid>
    </>
  )
}
