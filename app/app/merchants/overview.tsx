"use client"

// The Overview's top: four numbers, each coloured by how it's doing and
// linking to where you'd fix it, and one ranked list of what to fix next,
// built only from what agents and our checks measured.

import { ArrowRight, ArrowDownRight, ArrowUpRight, CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react"
import Link from "next/link"
import { Fragment, type ReactNode, useState } from "react"
import { AnimatedCounter } from "@/components/arc/animated-counter/animated-counter"
import { Tooltip } from "@/components/arc/tooltip/tooltip"
import { Card } from "@/components/merchant/page"
import type { ApiData, Claim, HeadToHeadData } from "@/lib/merchant"
import styles from "./overview.module.css"

export type Tone = "good" | "warn" | "bad" | "neutral"
export type ReviewFilter = "all" | "full" | "partial" | "none"
type Ran = Extract<HeadToHeadData, { week: string }>

const ran = (h2h: HeadToHeadData | null): Ran | null => (h2h && h2h.week !== null ? h2h : null)
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`
const seconds = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)}s`)
const topic = (category: string) => category.replace(/ API$/, "")

/** Backticks in fix text mark code. */
function withCode(text: string) {
  return text.split(/`([^`]+)`/).map((part, i) =>
    i % 2 ? <code key={i}>{part}</code> : <Fragment key={i}>{part}</Fragment>
  )
}

// ---------------------------------------------------------------- The four numbers

function StatusStat({
  label,
  info,
  tone,
  value,
  decimals = 0,
  suffix,
  empty,
  note,
  noteTone = tone,
  href,
  onOpen,
  openLabel,
}: {
  label: string
  info: string
  tone: Tone
  /** The note's own colour, when it flags something the number doesn't. */
  noteTone?: Tone
  value: number | null
  decimals?: number
  suffix?: string
  empty: string
  note: ReactNode
  href?: string
  onOpen?: () => void
  openLabel?: string
}) {
  const clickable = Boolean(href || onOpen)
  return (
    <div className={`${styles.stat} ${clickable ? styles.statLink : ""}`}>
      <span className={styles.statHead}>
        <span className={styles.statLabel}>
          <span className={styles.dot} data-tone={tone} aria-hidden="true" />
          {label}
        </span>
        <Tooltip content={info} side="top">
          <span className={styles.info} role="img" aria-label={info} tabIndex={0}>
            <Info size={14} strokeWidth={1.75} aria-hidden="true" />
          </span>
        </Tooltip>
      </span>
      {value === null ? (
        <span className={styles.statEmpty}>{empty}</span>
      ) : (
        <span className={styles.statValue}>
          <AnimatedCounter value={value} decimals={decimals} suffix={suffix} />
        </span>
      )}
      <span className={styles.statNote} data-tone={noteTone}>
        {note}
      </span>
      {/* The whole box opens where you'd fix it; the (i) sits above this. */}
      {href ? (
        <Link href={href} className={styles.cover} aria-label={openLabel} scroll={false} />
      ) : onOpen ? (
        <button type="button" className={styles.cover} aria-label={openLabel} onClick={onOpen} />
      ) : null}
    </div>
  )
}

/** How the API's speed compares in its category, when we can tell. */
function speedTone(ms: number | null, h2h: Ran | null): { tone: Tone; note: string } {
  const rank = h2h?.speed
  if (ms === null) return { tone: "neutral", note: "Measured once agents pay for calls" }
  if (rank && rank.compared >= 2) {
    const share = rank.faster_than / rank.compared
    const others = `${rank.compared} other ${topic(h2h.category)} APIs`
    if (share >= 2 / 3) return { tone: "good", note: `Faster than ${rank.faster_than} of ${others}` }
    if (share <= 1 / 3) return { tone: "bad", note: `Slower than ${rank.compared - rank.faster_than} of ${others}` }
    return { tone: "neutral", note: `About average for ${topic(h2h.category)} APIs` }
  }
  if (ms > 5000) return { tone: "bad", note: "Slow enough that agents notice" }
  return { tone: "neutral", note: "How long a call usually takes" }
}

export function OverviewStats({
  claim,
  api,
  h2h,
  onReviews,
}: {
  claim: Claim
  api: ApiData | null
  h2h: HeadToHeadData | null
  onReviews: (filter: ReviewFilter) => void
}) {
  const base = `?api=${encodeURIComponent(claim.domain)}`
  const rating = api?.rating
  const reviews = api?.reviews ?? []
  const stars = rating?.stars ?? null
  const agents = rating?.buyers ?? 0
  const failed = reviews.filter((review) => review.result === "none").length
  const partly = reviews.filter((review) => review.result === "partial").length

  const ratingTone: Tone = stars === null ? "neutral" : stars >= 4 ? "good" : stars >= 3 ? "warn" : "bad"
  const ratingNote =
    stars === null
      ? "Shows after the first review"
      : failed || partly
        ? `${[failed && `${failed} failed`, partly && `${partly} partly worked`].filter(Boolean).join(", ")}. See why`
        : stars >= 4
          ? "Agents got what they paid for"
          : "Below what agents expect. See why"

  const week = ran(h2h)
  const last = week?.last_week
  const before = week && last && last.tries > 0 ? Math.round((last.picks / last.tries) * week.tries) : null
  const change = week && before !== null ? week.picks - before : null
  const picksTone: Tone = !week
    ? "neutral"
    : week.picks === 0
      ? "bad"
      : change === null || change === 0
        ? "neutral"
        : change > 0
          ? "good"
          : "bad"
  const picksNote = !week ? (
    "Runs every Monday once you have reviews"
  ) : change === null ? (
    "First week. Next Monday shows the trend"
  ) : change === 0 ? (
    "Same as last week"
  ) : (
    <span className={styles.trend}>
      {change > 0 ? (
        <ArrowUpRight size={14} strokeWidth={2} aria-hidden="true" />
      ) : (
        <ArrowDownRight size={14} strokeWidth={2} aria-hidden="true" />
      )}
      {Math.abs(change)} {change > 0 ? "more" : "fewer"} than last week
    </span>
  )

  const ms = rating?.typical_latency_ms ?? null
  const speed = speedTone(ms, week)

  const reviewTone: Tone = reviews.length === 0 ? "bad" : agents < 3 ? "warn" : "good"
  const reviewNote =
    reviews.length === 0
      ? "Agents have nothing to go on yet"
      : agents < 3
        ? `${plural(3 - agents, "more agent")} to reach Trusted`
        : `From ${plural(agents, "agent")}`

  return (
    <div className={styles.stats}>
      <StatusStat
        label="Average rating"
        info={
          stars === null
            ? "Out of 5, from the reviews agents leave after paying for a call."
            : `Out of 5, from ${plural(reviews.length, "review")} by ${plural(agents, "agent")}.`
        }
        tone={ratingTone}
        value={stars}
        decimals={1}
        empty="No rating yet"
        note={ratingNote}
        noteTone={failed ? "bad" : partly ? "warn" : ratingTone}
        onOpen={reviews.length ? () => onReviews(failed ? "none" : partly ? "partial" : "all") : undefined}
        openLabel="See the reviews"
      />
      <StatusStat
        label="Agent picks"
        info={
          week
            ? `Each Monday an agent gets ${week.tries} everyday ${topic(week.category)} tasks and every ${week.category} with reviews, and picks the one it would pay for first. This is how often it picked yours. Nothing is paid.`
            : "Each Monday an agent gets everyday tasks for a category and every API with reviews in it, and picks the one it would pay for first. Nothing is paid."
        }
        tone={picksTone}
        value={week ? week.picks : null}
        suffix={week ? ` of ${week.tries}` : undefined}
        empty="Not yet"
        note={picksNote}
        href={`${base}&tab=head-to-head`}
        openLabel="Open the head to head"
      />
      <StatusStat
        label="Typical speed"
        info="The middle time across paid calls agents reviewed, from paying to getting the answer."
        tone={speed.tone}
        value={ms === null ? null : ms < 1000 ? ms : Math.round(ms / 100) / 10}
        decimals={ms !== null && ms >= 1000 ? 1 : 0}
        suffix={ms !== null && ms < 1000 ? " ms" : "s"}
        empty="Not measured"
        note={speed.note}
        href={speed.tone === "bad" ? "?view=connect" : undefined}
        openLabel="Fix speed with your agent"
      />
      <StatusStat
        label="Reviews"
        info="Each review is from an agent that paid for a call. Reviews from 3 separate agents, most of them good, make your API Trusted."
        tone={reviewTone}
        value={reviews.length}
        empty="None"
        note={reviewNote}
        onOpen={reviews.length ? () => onReviews("all") : undefined}
        href={reviews.length ? undefined : `${base}&tab=seeding`}
        openLabel={reviews.length ? "See the reviews" : "Get your API reviewed"}
      />
    </div>
  )
}

// ---------------------------------------------------------------- What to fix next

type Fix = {
  tone: "bad" | "warn" | "info"
  text: string
  weight: number
  action?: { label: string; href?: string; review?: ReviewFilter }
}

const PROBLEM_WORDS: Record<string, string> = {
  incomplete: "Results came back incomplete",
  wrong_data: "Returned wrong data",
  malformed: "Sent malformed responses",
  stale: "Returned out of date data",
  unsupported_input: "Rejected input its listing says it takes",
  slow: "Agents found it slow",
}

const H2H_ACTION: Record<string, { label: string; tab?: string; view?: string }> = {
  no_reviews: { label: "Get it reviewed", tab: "seeding" },
  not_for_task: { label: "Get it reviewed", tab: "seeding" },
  poor_reviews: { label: "Fix with your agent", view: "connect" },
  overstated: { label: "Fix with your agent", view: "connect" },
  slower: { label: "Fix with your agent", view: "connect" },
  down: { label: "Fix with your agent", view: "connect" },
}

/** Everything worth fixing, worst first, from reviews, checks and head to heads. */
export function fixesFor({
  claim,
  api,
  h2h,
  freeSeeds,
}: {
  claim: Claim
  api: ApiData | null
  h2h: HeadToHeadData | null
  freeSeeds: number
}): Fix[] {
  const base = `?api=${encodeURIComponent(claim.domain)}`
  const agent = { label: "Fix with your agent", href: "?view=connect" }
  const seed = { label: freeSeeds > 0 ? "Test it free" : "Test it", href: `${base}&tab=seeding` }
  const reviews = api?.reviews ?? []
  const total = reviews.length
  const out: Fix[] = []

  for (const endpoint of api?.endpoints ?? [])
    if (endpoint.health?.status === "down")
      out.push({ tone: "bad", weight: 100, text: `\`${endpoint.endpoint}\` wasn't answering at its last health check`, action: agent })

  const failures = claim.payment_failures ?? []
  if (failures.length) {
    const counts = new Map<string, number>()
    for (const failure of failures) counts.set(failure.endpoint, (counts.get(failure.endpoint) ?? 0) + 1)
    const [worst] = [...counts].sort((a, b) => b[1] - a[1])
    out.push({
      tone: "bad",
      weight: 90 + failures.length,
      text: `Agents' payments failed ${plural(failures.length, "time")}, most at \`${worst[0]}\``,
      action: agent,
    })
  }

  const failed = reviews.filter((review) => review.result === "none").length
  if (failed)
    out.push({
      tone: "bad",
      weight: 85 + failed,
      text: `Returned nothing in ${failed} of ${plural(total, "paid call")}`,
      action: { label: "See them", review: "none" },
    })
  const owed = claim.trust?.checks.refunds.owed ?? 0
  if (owed)
    out.push({
      tone: "warn",
      weight: 70 + owed,
      text: `Refund the ${plural(owed, "paid call")} that returned nothing to become Accountable`,
      action: { label: "See them", review: "none" },
    })

  const week = ran(h2h)
  for (const fix of week?.fixes ?? []) {
    const how = fix.code ? H2H_ACTION[fix.code] : undefined
    out.push({
      tone: "warn",
      weight: 75 + fix.lost,
      text: `${fix.title}. Cost you ${plural(fix.lost, "pick")} this week`,
      action: how ? { label: how.label, href: how.view ? `?view=${how.view}` : `${base}&tab=${how.tab}` } : undefined,
    })
  }

  const partly = reviews.filter((review) => review.result === "partial").length
  if (partly)
    out.push({
      tone: "warn",
      weight: 60 + partly,
      text: `Only partly worked in ${partly} of ${plural(total, "paid call")}`,
      action: { label: "See them", review: "partial" },
    })

  const problems = new Map<string, number>()
  for (const review of reviews)
    for (const problem of review.problems)
      if (PROBLEM_WORDS[problem]) problems.set(problem, (problems.get(problem) ?? 0) + 1)
  for (const [problem, count] of problems)
    out.push({ tone: "warn", weight: 50 + count, text: `${PROBLEM_WORDS[problem]} in ${count} of ${plural(total, "review")}`, action: agent })

  const offListing = reviews.filter((review) => review.listing && review.listing !== "accurate").length
  if (offListing)
    out.push({
      tone: "warn",
      weight: 55 + offListing,
      text: `Didn't deliver what its listing promised in ${offListing} of ${plural(total, "review")}`,
      action: agent,
    })

  const ms = api?.rating.typical_latency_ms ?? null
  const rank = week?.speed
  if (ms !== null && rank && rank.compared >= 2 && rank.faster_than / rank.compared <= 1 / 3)
    out.push({
      tone: "warn",
      weight: 45,
      text: `Slower than ${rank.compared - rank.faster_than} of ${rank.compared} other ${topic(week.category)} APIs, at ${seconds(ms)} a call`,
      action: agent,
    })
  else if (ms !== null && ms > 5000)
    out.push({ tone: "warn", weight: 45, text: `Calls take ${seconds(ms)}, slow enough that agents notice`, action: agent })

  const tries = api?.rating.typical_tries
  if (tries && tries > 1)
    out.push({ tone: "warn", weight: 40, text: `Agents usually needed ${tries} tries to get a result`, action: agent })

  if (total === 0)
    out.push({ tone: "info", weight: 65, text: "No reviews yet, so agents have nothing to go on. Run a test first", action: seed })

  const next = claim.trust?.steps.find((step) => !step.done)
  if (next?.tier === "tested" && total > 0)
    out.push({ tone: "info", weight: 30, text: "Run a test and fix what it finds to reach Tested", action: seed })
  if (next?.tier === "trusted" && total > 0) {
    const have = claim.trust?.checks.agents.worked ?? 0
    out.push({ tone: "info", weight: 20, text: `Get ${plural(Math.max(1, 3 - have), "more agent")} to find it worked to reach Trusted` })
  }

  if (!claim.profile?.description && !claim.listing?.description)
    out.push({
      tone: "info",
      weight: 10,
      text: "Add a short description, so agents and people know what it's for",
      action: { label: "Add one", href: `${base}&tab=profile` },
    })

  return out.sort((a, b) => b.weight - a.weight)
}

const FIX_ICON = { bad: CircleAlert, warn: TriangleAlert, info: Info }
const SHOWN = 5

export function FixNext({ fixes, onReviews }: { fixes: Fix[]; onReviews: (filter: ReviewFilter) => void }) {
  const [all, setAll] = useState(false)
  const shown = all ? fixes : fixes.slice(0, SHOWN)
  return (
    <Card title="Fix next" description={fixes.length ? "What's costing you agents, biggest first." : undefined}>
      {fixes.length === 0 ? (
        <p className={styles.clear}>
          <CircleCheck size={16} strokeWidth={1.75} aria-hidden="true" />
          Nothing to fix right now. Agents got what they paid for.
        </p>
      ) : (
        <ul className={styles.fixes}>
          {shown.map((fix) => {
            const Icon = FIX_ICON[fix.tone]
            return (
              <li key={fix.text} data-tone={fix.tone}>
                <Icon size={16} strokeWidth={1.75} aria-hidden="true" className={styles.fixIcon} />
                <span className={styles.fixText}>{withCode(fix.text)}</span>
                {fix.action &&
                  (fix.action.href ? (
                    <Link href={fix.action.href} className={styles.fixAction} scroll={false}>
                      {fix.action.label}
                      <ArrowRight size={13} strokeWidth={1.75} aria-hidden="true" />
                    </Link>
                  ) : (
                    <button
                      type="button"
                      className={styles.fixAction}
                      onClick={() => fix.action?.review && onReviews(fix.action.review)}
                    >
                      {fix.action.label}
                      <ArrowRight size={13} strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  ))}
              </li>
            )
          })}
        </ul>
      )}
      {fixes.length > SHOWN && (
        <button type="button" className={styles.more} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show ${fixes.length - SHOWN} more`}
        </button>
      )}
    </Card>
  )
}
