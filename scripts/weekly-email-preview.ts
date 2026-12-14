// Renders every weekly email story with sample data into one page, so the
// templates can be reviewed without sending anything:
//
//   node --experimental-strip-types scripts/weekly-email-preview.ts
//
// Writes docs/mocks/weekly-email.html. Prices, speeds and rivals come from the
// weather category on 402reviews; the pick counts and reasons are made up.

import { readFileSync, writeFileSync } from "node:fs"
import {
  renderWeeklyEmail,
  type Fix,
  type HeadToHead,
  type WeeklyReport,
} from "../server/src/v1/weekly-email.ts"

const root = new URL("../", import.meta.url)
const dataUri = (path: string) =>
  `data:image/png;base64,${readFileSync(new URL(path, root)).toString("base64")}`
const assets = { logo: dataUri("app/public/email/logo.png"), logoDark: dataUri("app/public/email/logo-dark.png") }

const nimbus = { domain: "nimbus.clawca.sh" }
const lonestar = { domain: "weather.lonestaroracle.xyz" }
const stable = { domain: "cloudcast.example" }
const onrender = { domain: "agent-data-api-ui1c.onrender.com" }

const won = (rival: HeadToHead["rival"], count: number, reason: string): HeadToHead => ({ rival, side: "won", count, reason })
const lost = (rival: HeadToHead["rival"], count: number, reason: string): HeadToHead => ({ rival, side: "lost", count, reason })

const testForecast = (lostYou: number): Fix => ({ title: "Test `/forecast`", detail: "Your free seed covers it.", lost: lostYou })
const say7Day = (lostYou: number): Fix => ({
  title: "Say “7-day forecast” in your listing",
  detail: "Your `/forecast` already does it.",
  lost: lostYou,
})

const losingWeek = [
  won(nimbus, 2, "Cheaper, and nimbus wasn't answering."),
  won(lonestar, 1, "Same job for $0.001 instead of $0.02, and faster."),
  lost(stable, 4, "Needed a 5-day forecast. skycast's /forecast has no reviews yet."),
  lost(onrender, 3, "Searched for a 7-day forecast. skycast didn't come up."),
]

const base: WeeklyReport = {
  api: { domain: "skycast.clawca.sh", name: "skycast" },
  category: "weather API",
  week: { start: "2026-12-07", end: "2026-12-13" },
  tries: 10,
  picks: 3,
  headToHead: losingWeek,
  fixes: [testForecast(4), say7Day(3)],
  newReviews: { count: 0 },
  trust: { tier: "accountable", next: "trusted" },
  links: {
    dashboard: "https://providers.402reviews.xyz/?api=skycast.clawca.sh",
    unsubscribe: "https://providers.402reviews.xyz/?view=emails",
  },
}

const stories: { title: string; when: string; report: WeeklyReport }[] = [
  {
    title: "First report",
    when: "A merchant's first week, before there's anything to compare.",
    report: { ...base, newReviews: { count: 1, stars: 5 } },
  },
  {
    title: "Lost picks",
    when: "Picks fell by 2 or more since last week.",
    report: { ...base, lastWeek: { tries: 10, picks: 6, beatBy: [onrender.domain] } },
  },
  {
    title: "Won picks",
    when: "Picks rose by 2 or more since last week.",
    report: {
      ...base,
      picks: 6,
      lastWeek: { tries: 10, picks: 3, beatBy: [stable.domain, onrender.domain] },
      headToHead: [
        won(stable, 3, "/forecast has reviews now, and it's half the price."),
        won(nimbus, 2, "nimbus wasn't answering."),
        won(lonestar, 1, "Same job for $0.001 instead of $0.02."),
        lost(onrender, 4, "Searched for a 7-day forecast. skycast didn't come up."),
      ],
      fixes: [say7Day(4)],
    },
  },
  {
    title: "New rival",
    when: "Picks held, but an API that didn't beat you last week beat you twice or more.",
    report: {
      ...base,
      picks: 5,
      lastWeek: { tries: 10, picks: 5, beatBy: [onrender.domain] },
      headToHead: [
        won(nimbus, 3, "Cheaper, and nimbus wasn't answering."),
        won(lonestar, 2, "Same job for $0.001 instead of $0.02."),
        lost(stable, 3, "Lists a 5-day forecast. skycast's /forecast has no reviews yet."),
        lost(onrender, 2, "Searched for a 7-day forecast. skycast didn't come up."),
      ],
      fixes: [testForecast(3), say7Day(2)],
    },
  },
  {
    title: "New review",
    when: "Picks held, no new rival, and the API got a review.",
    report: {
      ...base,
      picks: 6,
      lastWeek: { tries: 10, picks: 6, beatBy: [onrender.domain] },
      headToHead: [
        won(stable, 2, "/forecast is reviewed, and it's half the price."),
        won(nimbus, 2, "nimbus wasn't answering."),
        won(lonestar, 2, "Same job for $0.001 instead of $0.02."),
        lost(onrender, 4, "Searched for a 7-day forecast. skycast didn't come up."),
      ],
      fixes: [say7Day(4)],
      newReviews: {
        count: 1,
        stars: 5,
        quote: "Current conditions came back in about a second, with every field the listing named.",
        task: "checked the weather before a trip.",
      },
    },
  },
  {
    title: "Clean sweep",
    when: "Agents picked the API every time.",
    report: {
      ...base,
      picks: 10,
      lastWeek: { tries: 10, picks: 6, beatBy: [onrender.domain] },
      headToHead: [
        won(stable, 4, "/forecast is reviewed, and it's half the price."),
        won(onrender, 3, "Listed a 7-day forecast, with reviews to back it."),
        won(nimbus, 2, "nimbus wasn't answering."),
        won(lonestar, 1, "Same job for $0.001 instead of $0.02."),
      ],
      fixes: [],
      trust: { tier: "trusted" },
    },
  },
  {
    title: "Steady",
    when: "Nothing above happened. The plain count leads.",
    report: { ...base, lastWeek: { tries: 10, picks: 3, beatBy: [stable.domain, onrender.domain] } },
  },
]

const esc = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!)

const sections = stories.map(({ title, when, report }, i) => {
  const email = renderWeeklyEmail(report, assets)
  return `
<section id="${email.kind}">
  <h2><span class="n">${i + 1}</span>${esc(title)}</h2>
  <p class="when">${esc(when)}</p>
  <div class="note">
    <div class="noteIcon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg></div>
    <div class="noteText">
      <div class="noteTop"><b>402reviews</b><span>now</span></div>
      <div class="subject">${esc(email.subject)}</div>
      <div class="preview">${esc(email.preview)}</div>
    </div>
  </div>
  <p class="counts">Subject ${email.subject.length} characters · preview ${email.preview.length}</p>
  <iframe title="${esc(title)} email" srcdoc="${esc(email.html)}" height="900"></iframe>
  <details><summary>Plain-text version</summary><pre>${esc(email.text)}</pre></details>
</section>`
})

const rules = stories
  .map(({ title, when, report }) => {
    const email = renderWeeklyEmail(report, assets)
    return `<tr><td><a href="#${email.kind}">${esc(title)}</a></td><td>${esc(when)}</td><td>${esc(email.subject)}</td></tr>`
  })
  .join("")

const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Weekly email templates</title>
<style>
  :root { --bg: #ffffff; --fg: #18181b; --muted: #71717a; --rule: #ececef; --card: #f4f4f5; --chip: #e4e4e7; }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #111113; --fg: #f4f4f5; --muted: #a1a1aa; --rule: #27272a; --card: #1c1c1f; --chip: #3f3f46; }
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; }
  main { max-width: 680px; margin: 0 auto; padding: 40px 16px 80px; }
  h1 { margin: 0; font-size: 24px; font-weight: 600; letter-spacing: -.01em; }
  .lede { margin: 6px 0 0; color: var(--muted); }
  table.rules { width: 100%; margin-top: 24px; border-collapse: collapse; font-size: 13px; }
  .rules th { text-align: left; font-weight: 500; color: var(--muted); padding: 0 12px 8px 0; }
  .rules td { border-top: 1px solid var(--rule); padding: 9px 12px 9px 0; vertical-align: top; }
  .rules td:first-child { white-space: nowrap; }
  .rules a { color: inherit; }
  section { margin-top: 56px; padding-top: 32px; border-top: 1px solid var(--rule); }
  h2 { display: flex; align-items: center; gap: 10px; margin: 0; font-size: 18px; font-weight: 600; }
  .n { display: inline-grid; place-items: center; width: 22px; height: 22px; border-radius: 11px; background: var(--card); font-size: 12px; }
  .when { margin: 4px 0 0; color: var(--muted); font-size: 14px; }
  .note { display: flex; gap: 10px; max-width: 360px; margin-top: 16px; padding: 11px 13px; border-radius: 18px; background: var(--card); font-size: 13px; line-height: 1.35; }
  .noteIcon { flex: none; display: grid; place-items: center; width: 30px; height: 30px; border-radius: 7px; background: var(--chip); color: var(--muted); }
  .noteText { min-width: 0; flex: 1; }
  .noteTop { display: flex; } .noteTop span { margin-left: auto; color: var(--muted); font-size: 12px; }
  .subject { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .preview { color: var(--muted); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .counts { margin: 8px 0 0; color: var(--muted); font-size: 12px; }
  iframe { display: block; width: 100%; margin-top: 20px; border: 1px solid var(--rule); border-radius: 12px; background: #fff; }
  details { margin-top: 12px; font-size: 13px; }
  summary { cursor: pointer; color: var(--muted); }
  pre { overflow-x: auto; padding: 14px; border-radius: 10px; background: var(--card); font: 12px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; }
</style>
</head>
<body>
<main>
  <h1>Weekly email templates</h1>
  <p class="lede">One email, seven stories. Every Monday the subject leads with whatever moved most, checked in this order.</p>
  <table class="rules"><thead><tr><th>Story</th><th>Sent when</th><th>Subject</th></tr></thead><tbody>${rules}</tbody></table>
  ${sections.join("")}
</main>
<script>
  for (const frame of document.querySelectorAll("iframe")) {
    const fit = () => { try { frame.style.height = Math.ceil(frame.contentDocument.body.getBoundingClientRect().height) + 2 + "px" } catch {} }
    frame.addEventListener("load", fit)
    fit()
    addEventListener("resize", fit)
  }
</script>
</body>
</html>
`

writeFileSync(new URL("docs/mocks/weekly-email.html", root), page)
console.log(stories.map(({ report }) => renderWeeklyEmail(report, assets)).map((e) => `${e.kind.padEnd(7)} ${e.subject}  |  ${e.preview}`).join("\n"))
