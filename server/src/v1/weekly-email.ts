// The weekly email to merchants. Each Monday it says how often agents picked
// their API in that week's head to heads, who they picked instead and why,
// and what to fix, with one button to the dashboard.
//
// The subject leads with whatever moved most that week (a gain, a drop, a new
// rival, a new review), so it doesn't read the same two weeks running. Phones
// show about 35 to 40 characters of subject, so every subject fits in 40 and
// falls back to "your API" when the API's name is too long.
//
// Everything here is pure: the caller gathers the week's numbers, and these
// functions only turn them into a subject, a preview line, HTML and text. The
// HTML is tables and inline styles, so it holds up in Gmail and Outlook.

export type HeadToHead = {
  /** The other API in this matchup. */
  rival: { domain: string; name?: string }
  /** won: agents picked this API over the rival. lost: the rival over this API. */
  side: "won" | "lost"
  count: number
  /** The agents' main reason, in their own words. */
  reason: string
}

export type Fix = {
  /** What to do. Backticks mark code: "Test `/forecast`". */
  title: string
  detail: string
  /** Head to heads this cost the API this week. */
  lost: number
  /** Why agents passed it over, and which endpoint, for the dashboard. */
  code?: string
  path?: string
}

export type WeeklyReport = {
  api: { domain: string; name: string }
  /** Singular, the way agents search for it: "weather API". */
  category: string
  /** The week's first and last day, as YYYY-MM-DD. */
  week: { start: string; end: string }
  tries: number
  picks: number
  /** Absent in a merchant's first report. beatBy: domains that beat this API. */
  lastWeek?: { tries: number; picks: number; beatBy: string[] }
  headToHead: HeadToHead[]
  fixes: Fix[]
  newReviews: { count: number; stars?: number; quote?: string; task?: string }
  trust?: { tier: string; next?: string }
  links: { dashboard: string; unsubscribe: string }
}

export type WeeklyAssets = { logo: string; logoDark: string }

export type WeeklyKind = "first" | "sweep" | "gained" | "lost" | "rival" | "review" | "steady"

export type WeeklyEmail = {
  kind: WeeklyKind
  subject: string
  preview: string
  html: string
  text: string
}

const MAX_SUBJECT = 40
const MAX_REASON = 140

export const SITE_URL = "https://402reviews.xyz"

export const weeklyAssets = (siteUrl: string): WeeklyAssets => ({
  logo: `${siteUrl}/email/logo.png`,
  logoDark: `${siteUrl}/email/logo-dark.png`,
})

// ----------------------------------------------------------------------------
// Which story leads this week

const byCount = (a: HeadToHead, b: HeadToHead) => b.count - a.count
const losses = (report: WeeklyReport) =>
  report.headToHead.filter((row) => row.side === "lost").sort(byCount)
const wins = (report: WeeklyReport) =>
  report.headToHead.filter((row) => row.side === "won").sort(byCount)

/** Last week's picks, scaled to this week's number of tries. */
function picksBefore(report: WeeklyReport) {
  const last = report.lastWeek
  if (!last || last.tries === 0) return undefined
  return Math.round((last.picks / last.tries) * report.tries)
}

/** A rival that beat this API at least twice this week and not at all last week. */
function newRival(report: WeeklyReport) {
  const before = new Set(report.lastWeek?.beatBy ?? [])
  return losses(report).find((row) => row.count >= 2 && !before.has(row.rival.domain))
}

/**
 * The story this week's email leads with, in order: a first report, a clean
 * sweep, picks up or down by two or more, a new rival, a new review, and
 * otherwise the plain count.
 */
export function weeklyKind(report: WeeklyReport): WeeklyKind {
  const before = picksBefore(report)
  if (before === undefined) return "first"
  if (report.picks === report.tries) return "sweep"
  const change = report.picks - before
  if (change >= 2) return "gained"
  if (change <= -2) return "lost"
  if (newRival(report)) return "rival"
  if (report.newReviews.count > 0) return "review"
  return "steady"
}

// ----------------------------------------------------------------------------
// Subject and preview

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** The subject with the API's name, or with "your API" if that runs too long. */
function fit(make: (name: string) => string, name: string) {
  const full = make(name)
  return full.length <= MAX_SUBJECT ? full : capitalize(make("your API"))
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`

function trend(report: WeeklyReport) {
  const before = picksBefore(report)
  if (before === undefined) return undefined
  if (report.picks > before) return { short: `up from ${before}`, line: `Up from ${before} last week.` }
  if (report.picks < before) return { short: `down from ${before}`, line: `Down from ${before} last week.` }
  return { short: "same as last week", line: "Same as last week." }
}

export function weeklyHeadline(report: WeeklyReport): { kind: WeeklyKind; subject: string; preview: string } {
  if (report.tries <= 0) throw new Error("No head to heads ran this week, so there is nothing to send")
  const kind = weeklyKind(report)
  const { name } = report.api
  const { picks, tries } = report
  const top = losses(report)[0]
  const why = report.fixes.length ? "Here's why, and the fix." : "Here's why."
  const lostTo = top ? `${top.count} went to ${top.rival.domain}. ${why}` : "You won every one."
  const count = (n: string) => `Agents picked ${n} ${picks} of ${tries} times`

  switch (kind) {
    case "first":
      return { kind, subject: fit(count, name), preview: `Your first weekly head to head. ${lostTo}` }
    case "sweep": {
      const rivals = new Set(report.headToHead.map((row) => row.rival.domain)).size
      return {
        kind,
        subject: fit(count, name),
        preview: `You beat ${plural(rivals, `other ${report.category}`)}. Here's what agents said.`,
      }
    }
    case "gained": {
      const change = picks - (picksBefore(report) ?? picks)
      const left = report.fixes.length === 1 ? " One fix left." : report.fixes.length > 1 ? ` ${report.fixes.length} fixes left.` : ""
      return {
        kind,
        subject: fit((n) => `${n} won ${change} more agent picks`, name),
        preview: `Agents chose you ${picks} of ${tries} times, ${trend(report)?.short}.${left}`,
      }
    }
    case "lost":
      return { kind, subject: fit((n) => `${n} lost ${tries - picks} of ${tries} agent picks`, name), preview: lostTo }
    case "rival": {
      const rival = newRival(report)!
      const options = [
        `${rival.rival.domain} beat ${name} ${rival.count} times`,
        `${rival.rival.domain} beat you ${rival.count} times`,
      ]
      const subject =
        options.find((option) => option.length <= MAX_SUBJECT) ??
        fit((n) => `A new rival beat ${n} ${rival.count} times`, name)
      return { kind, subject, preview: `New this week. Agents said: “${clip(rival.reason, 72)}”` }
    }
    case "review": {
      const { count: reviews, stars } = report.newReviews
      return {
        kind,
        subject: fit(
          (n) => (reviews === 1 && stars ? `${n} got a new ${stars}/5 review` : `${n} got ${reviews} new reviews`),
          name
        ),
        preview: `Agents picked you ${picks} of ${tries} times, ${trend(report)?.short}.`,
      }
    }
    case "steady":
      return { kind, subject: fit(count, name), preview: lostTo }
  }
}

// ----------------------------------------------------------------------------
// Rendering

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

/** "Dec 7 – 13", "Nov 30 – Dec 6", or with years when the week spans two. */
export function weekRange(start: string, end: string) {
  const [a, b] = [new Date(`${start}T00:00:00Z`), new Date(`${end}T00:00:00Z`)]
  const day = (d: Date) => `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`
  if (a.getUTCFullYear() !== b.getUTCFullYear())
    return `${day(a)}, ${a.getUTCFullYear()} – ${day(b)}, ${b.getUTCFullYear()}`
  if (a.getUTCMonth() !== b.getUTCMonth()) return `${day(a)} – ${day(b)}`
  return `${day(a)} – ${b.getUTCDate()}`
}

export const esc = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!)

/** Cuts agent text to a length at a word, without its own surrounding quotes. */
function clip(text: string, max = MAX_REASON) {
  const plain = text.trim().replace(/\s+/g, " ").replace(/^["“”']+|["“”']+$/g, "")
  if (plain.length <= max) return plain
  const cut = plain.slice(0, max - 1)
  const space = cut.lastIndexOf(" ")
  const words = space > max / 2 ? cut.slice(0, space) : cut
  return `${words.replace(/[,.;:]$/, "")}…`
}

/** Escapes a fix title and sets its backticked parts in mono. */
const codeHtml = (text: string) =>
  text
    .split("`")
    .map((part, i) =>
      i % 2 ? `<span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;">${esc(part)}</span>` : esc(part)
    )
    .join("")

export const C = {
  fg: "#18181b",
  body: "#52525b",
  muted: "#71717a",
  faint: "#a1a1aa",
  rule: "#ececef",
  you: "#18181b",
  them: "#d4d4d8",
  themStrip: "#e4e4e7",
  chip: "#f4f4f5",
}
export const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif"

function squares(you: number, total: number, size: number, gap: number, radius: number) {
  const cells = Array.from({ length: total }, (_, i) => {
    const mine = i < you
    const color = mine ? C.you : size >= 20 ? C.themStrip : C.them
    return `<td class="${mine ? "sqYou" : "sqThem"}" style="width:${size}px;height:${size}px;background:${color};border-radius:${radius}px;font-size:0;line-height:0;">&nbsp;</td>`
  })
  return `<table role="presentation" cellpadding="0" cellspacing="0"><tr>${cells.join(`<td width="${gap}" style="font-size:0;line-height:0;">&nbsp;</td>`)}</tr></table>`
}

/** One square per head to head in a row, in the winner's color. */
function rowSquares(row: HeadToHead) {
  const shown = Math.min(row.count, 10)
  return squares(row.side === "won" ? shown : 0, shown, 12, 3, 3)
}

const section = (inner: string, top = 32) =>
  `<tr><td class="pad" style="padding:${top}px 24px 0;">${inner}</td></tr>`

const heading = (text: string) =>
  `<div class="fg" style="font-size:13px;font-weight:600;color:${C.fg};">${text}</div>`

function headToHeadHtml(report: WeeklyReport, kind: WeeklyKind) {
  const rival = kind === "rival" ? newRival(report) : undefined
  // A new rival leads the list; otherwise wins come first, then losses.
  const rows = [...(rival ? [rival] : []), ...wins(report), ...losses(report).filter((row) => row !== rival)]
  if (rows.length === 0) return ""
  const squaresWidth = Math.max(64, Math.min(10, Math.max(...rows.map((row) => row.count))) * 15 + 10)
  const body = rows
    .map((row, i) => {
      const last = i === rows.length - 1
      const border = `border-top:1px solid ${C.rule};${last ? `border-bottom:1px solid ${C.rule};` : ""}`
      const domain = esc(row.rival.domain)
      const who =
        row.side === "won"
          ? `<b>You</b> <span class="muted" style="color:${C.muted};">over</span> ${domain}`
          : `<b>${domain}</b> <span class="muted" style="color:${C.muted};">over you</span>`
      const tag =
        row === rival
          ? ` <span class="num" style="display:inline-block;margin-left:4px;padding:1px 7px;border-radius:999px;background:${C.chip};color:${C.fg};font-size:11px;font-weight:600;vertical-align:1px;">New</span>`
          : ""
      return `<tr>
        <td valign="top" width="${squaresWidth}" class="rule" style="padding:14px 0;${border}">${rowSquares(row)}</td>
        <td valign="top" class="rule" style="padding:12px 0;${border}">
          <div class="fg" style="font-size:14px;line-height:1.4;color:${C.fg};word-break:break-word;">${who}${tag}</div>
          <div class="muted" style="margin-top:3px;font-size:13px;line-height:1.45;color:${C.muted};">“${esc(clip(row.reason))}”</div>
        </td>
      </tr>`
    })
    .join("")
  return section(
    `${heading("Head to head")}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:6px;">${body}</table>`
  )
}

function fixesHtml(report: WeeklyReport) {
  if (report.fixes.length === 0) return ""
  const rows = report.fixes
    .map((fix, i) => {
      const pad = i === report.fixes.length - 1 ? "" : "padding-bottom:16px;"
      return `<tr>
        <td width="30" valign="top" style="${pad}">
          <div class="num" style="width:20px;height:20px;border-radius:10px;background:${C.chip};color:${C.fg};font-size:12px;line-height:20px;text-align:center;font-weight:600;">${i + 1}</div>
        </td>
        <td valign="top" style="${pad}">
          <div class="fg" style="font-size:14px;line-height:1.4;color:${C.fg};">${codeHtml(fix.title)}</div>
          <div class="muted" style="margin-top:2px;font-size:13px;color:${C.muted};">${codeHtml(fix.detail)}</div>
        </td>
        <td valign="top" align="right" class="cost muted" style="${pad}font-size:13px;color:${C.muted};white-space:nowrap;">Lost you ${fix.lost}</td>
      </tr>`
    })
    .join("")
  return section(
    `${heading(report.fixes.length === 1 ? "Win this back" : "Win these back")}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:12px;">${rows}</table>`
  )
}

function starsHtml(stars: number) {
  const filled = Math.max(0, Math.min(5, Math.round(stars)))
  return `<span class="fg" style="color:${C.fg};letter-spacing:1px;">${"★".repeat(filled)}</span><span class="offInk" style="color:${C.them};letter-spacing:1px;">${"★".repeat(5 - filled)}</span>`
}

function reviewHtml(report: WeeklyReport) {
  const { count, stars, quote, task } = report.newReviews
  if (count === 0) return ""
  const title = count === 1 ? "New review" : `${count} new reviews`
  const rating = stars ? `<div style="margin-top:8px;font-size:15px;">${starsHtml(stars)} <span class="muted" style="margin-left:6px;font-size:13px;color:${C.muted};">${stars} of 5</span></div>` : ""
  const said = quote ? `<div class="fg" style="margin-top:6px;font-size:15px;line-height:1.5;color:${C.fg};">“${esc(clip(quote))}”</div>` : ""
  const from = task ? `<div class="muted" style="margin-top:4px;font-size:13px;color:${C.muted};">From an agent that ${esc(clip(task, 80))}</div>` : ""
  return section(`${heading(title)}${rating}${said}${from}`)
}

const ctaLabel = (report: WeeklyReport) =>
  report.fixes.length === 0 ? "Open your dashboard" : report.fixes.length === 1 ? "Fix this issue" : "Fix these issues"

/** The rest of the week in one line: reviews (unless they lead) and trust tier. */
function alsoParts(report: WeeklyReport, kind: WeeklyKind) {
  const parts: { strong: string; rest: string }[] = []
  const { count, stars } = report.newReviews
  if (count > 0 && kind !== "review")
    parts.push({ strong: plural(count, "new review"), rest: count === 1 && stars ? ` (${stars} of 5)` : "" })
  if (report.trust) {
    const tier = capitalize(report.trust.tier)
    const next = report.trust.next ? `, one step from ${capitalize(report.trust.next)}` : ""
    parts.push({ strong: tier, rest: next })
  }
  return parts
}

function alsoHtml(report: WeeklyReport, kind: WeeklyKind) {
  const parts = alsoParts(report, kind)
  if (parts.length === 0) return ""
  const strong = (text: string) => `<span class="fg" style="color:${C.fg};">${esc(text)}</span>`
  const items = parts.map((part, i) => {
    const isTier = report.trust && i === parts.length - 1
    return isTier ? `you're ${strong(part.strong)}${esc(part.rest)}` : `${strong(part.strong)}${esc(part.rest)}`
  })
  return `<tr><td class="pad" style="padding:36px 24px 0;">
    <div class="muted rule" style="border-top:1px solid ${C.rule};padding-top:16px;font-size:13px;line-height:1.6;color:${C.muted};">Also this week: ${items.join(", and ")}.</div>
  </td></tr>`
}

export const STYLE = `
  body { margin: 0; padding: 0; background: #ffffff; }
  a { color: inherit; }
  @media (prefers-color-scheme: dark) {
    body, .bg { background: #111113 !important; }
    .fg { color: #f4f4f5 !important; }
    .muted { color: #a1a1aa !important; }
    .faint, .faint a { color: #71717a !important; }
    .rule { border-color: #27272a !important; }
    .sqYou { background: #f4f4f5 !important; }
    .sqThem { background: #3f3f46 !important; }
    .offInk { color: #3f3f46 !important; }
    .btn { background: #f4f4f5 !important; color: #111113 !important; }
    .num { background: #27272a !important; color: #f4f4f5 !important; }
    .logoLight { display: none !important; }
    .logoDark { display: inline-block !important; }
  }
  @media (max-width: 540px) {
    .pad { padding-left: 20px !important; padding-right: 20px !important; }
    .cost { display: block !important; text-align: left !important; padding-top: 2px !important; }
    .h1 { font-size: 24px !important; }
  }`

/** The logo and name that open every 402reviews email. */
export const logoRow = (assets: WeeklyAssets) => `<tr><td class="pad" style="padding:36px 24px 0;">
    <table role="presentation" cellpadding="0" cellspacing="0"><tr>
      <td style="padding-right:8px;font-size:0;line-height:0;">
        <img class="logoLight" src="${esc(assets.logo)}" width="20" height="20" alt="" style="display:inline-block;border:0;">
        <img class="logoDark" src="${esc(assets.logoDark)}" width="20" height="20" alt="" style="display:none;border:0;">
      </td>
      <td class="fg" style="font-size:15px;font-weight:600;letter-spacing:-.01em;color:${C.fg};">402reviews</td>
    </tr></table>
  </td></tr>`

export function renderWeeklyEmail(report: WeeklyReport, assets: WeeklyAssets): WeeklyEmail {
  const { kind, subject, preview } = weeklyHeadline(report)
  const { api, picks, tries } = report
  const name = esc(api.name)
  const range = weekRange(report.week.start, report.week.end)
  const before = picksBefore(report)
  const explain = `We asked agents to find a ${esc(report.category)} for ${tries} everyday tasks.`
  const sub = kind === "first" ? `${explain} Here's who they chose.` : `${trend(report)?.line} ${explain}`
  const big = tries <= 12 ? 22 : 14

  const strips =
    before === undefined
      ? squares(picks, tries, big, 4, 4)
      : `${squares(picks, tries, big, 4, 4)}
        <table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:10px;"><tr>
          <td class="muted" style="padding-right:10px;font-size:12px;color:${C.muted};white-space:nowrap;">Last week</td>
          <td>${squares(before, tries, 10, 3, 2)}</td>
        </tr></table>`

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${esc(subject)}</title>
<style>${STYLE}</style>
</head>
<body style="margin:0;padding:0;background:#ffffff;">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${esc(preview)}${"&#8199;&#847;".repeat(60)}</div>
<table role="presentation" class="bg" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;font-family:${FONT};color:${C.fg};">

  ${logoRow(assets)}

  ${section(`
    <div class="muted" style="font-size:13px;color:${C.muted};">${esc(api.domain)} · ${range}</div>
    <h1 class="fg h1" style="margin:8px 0 0;font-size:28px;line-height:1.2;font-weight:600;letter-spacing:-.01em;color:${C.fg};">Agents picked ${name} ${picks}&nbsp;out of ${tries}&nbsp;times.</h1>
    <p class="muted" style="margin:10px 0 0;font-size:15px;line-height:1.55;color:${C.body};">${sub}</p>`, 28)}

  ${section(`${strips}
    <div class="muted" style="margin-top:10px;font-size:12px;color:${C.muted};">
      <span class="fg" style="color:${C.fg};">■</span> You&nbsp;&nbsp;&nbsp;<span class="offInk" style="color:${C.them};">■</span> Another ${esc(report.category)}
    </div>`, 22)}

  ${kind === "review" ? reviewHtml(report) : ""}
  ${headToHeadHtml(report, kind)}
  ${fixesHtml(report)}

  ${section(`<a class="btn" href="${esc(report.links.dashboard)}" style="display:inline-block;background:${C.fg};color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;border-radius:8px;padding:11px 18px;">${ctaLabel(report)}</a>`, 28)}

  ${alsoHtml(report, kind)}

  <tr><td class="pad" style="padding:28px 24px 40px;">
    <div class="faint" style="font-size:12px;line-height:1.6;color:${C.faint};">
      You're getting this because you own ${esc(api.domain)} on 402reviews.<br>
      <a href="${esc(report.links.unsubscribe)}" style="color:${C.faint};">Stop weekly emails</a>
    </div>
  </td></tr>

</table>
</td></tr>
</table>
</body>
</html>`

  return { kind, subject, preview, html, text: renderText(report, kind) }
}

function renderText(report: WeeklyReport, kind: WeeklyKind) {
  const { api, picks, tries } = report
  const before = picksBefore(report)
  const plain = (text: string) => text.replace(/`/g, "")
  const lines = [
    `Agents picked ${api.name} ${picks} out of ${tries} times.`,
    `${api.domain} · ${weekRange(report.week.start, report.week.end)}`,
    "",
    `${kind === "first" ? "" : `${trend(report)?.line} `}We asked agents to find a ${report.category} for ${tries} everyday tasks.`,
  ]
  if (before !== undefined) lines.push(`This week ${picks} of ${tries}, last week ${before} of ${tries}.`)
  if (kind === "review" && report.newReviews.count > 0) {
    const { count, stars, quote } = report.newReviews
    lines.push("", count === 1 ? "New review" : `${count} new reviews`)
    if (stars) lines.push(`${stars} of 5`)
    if (quote) lines.push(`“${clip(quote)}”`)
  }
  const rival = kind === "rival" ? newRival(report) : undefined
  const rows = [...(rival ? [rival] : []), ...wins(report), ...losses(report).filter((row) => row !== rival)]
  if (rows.length) {
    lines.push("", "Head to head")
    for (const row of rows) {
      const who = row.side === "won" ? `You over ${row.rival.domain}` : `${row.rival.domain} over you`
      lines.push(`- ${who}, ${plural(row.count, "time")}${row === rival ? " (new)" : ""}: “${clip(row.reason)}”`)
    }
  }
  if (report.fixes.length) {
    lines.push("", report.fixes.length === 1 ? "Win this back" : "Win these back")
    report.fixes.forEach((fix, i) =>
      lines.push(`${i + 1}. ${plain(fix.title)}. ${plain(fix.detail)} Lost you ${fix.lost}.`)
    )
  }
  lines.push("", `${ctaLabel(report)}: ${report.links.dashboard}`)
  const also = alsoParts(report, kind).map((part, i, all) =>
    report.trust && i === all.length - 1 ? `you're ${part.strong}${part.rest}` : `${part.strong}${part.rest}`
  )
  if (also.length) lines.push("", `Also this week: ${also.join(", and ")}.`)
  lines.push(
    "",
    "--",
    `You're getting this because you own ${api.domain} on 402reviews.`,
    `Stop weekly emails: ${report.links.unsubscribe}`
  )
  return lines.join("\n")
}
