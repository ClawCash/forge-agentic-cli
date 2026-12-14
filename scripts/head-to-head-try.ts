// Runs one category's head to heads against the live API without saving
// anything, prints each pick, and writes the weekly email one API would get:
//
//   ANTHROPIC_API_KEY=... node --experimental-strip-types scripts/head-to-head-try.ts weather skycast.clawca.sh
//
// Costs model tokens only (ten picks). The email goes to
// docs/mocks/weekly-email-live.html. Lookups are sent as the head-to-head
// client, so they never count as agent traffic.

import { readFileSync, writeFileSync } from "node:fs"
import Anthropic from "@anthropic-ai/sdk"
import {
  CATEGORY_LABELS,
  claudePicker,
  HEAD_TO_HEAD_CLIENT,
  runWeek,
  weekOf,
  weeklyPicks,
  type CheckResult,
} from "../server/src/v1/head-to-head.ts"
import { memoryApiReviewStore } from "../server/src/v1/store.ts"
import { renderWeeklyEmail } from "../server/src/v1/weekly-email.ts"

const [task = "weather", domain] = process.argv.slice(2)
const api = process.env.REVIEWS_API ?? "https://api.402reviews.xyz"
if (!process.env.ANTHROPIC_API_KEY) throw new Error("Set ANTHROPIC_API_KEY")

const headers = { "Content-Type": "application/json", "x-client-id": HEAD_TO_HEAD_CLIENT }
const store = memoryApiReviewStore()
const week = weekOf(new Date())

await runWeek(
  {
    // Every endpoint the public ratings file lists for the task.
    candidates: async (wanted) => {
      const ratings = (await (await fetch(`${api}/v1/ratings`, { headers })).json()) as {
        endpoints: Record<string, Record<string, Record<string, string>>>
      }
      return Object.entries(ratings.endpoints).flatMap(([host, paths]) =>
        Object.entries(paths)
          .filter(([, tasks]) => wanted in tasks)
          .map(([path]) => `https://${host}${path}`)
      )
    },
    check: async (urls, wanted) => {
      const response = await fetch(`${api}/v1/check`, {
        method: "POST",
        headers,
        body: JSON.stringify({ urls, task: wanted }),
      })
      if (!response.ok) throw new Error(`check returned HTTP ${response.status}`)
      return ((await response.json()) as { results: CheckResult[] }).results
    },
    pick: claudePicker(new Anthropic(), process.env.HEAD_TO_HEAD_MODEL || undefined),
    store,
  },
  week,
  [task]
)

const rows = await store.headToHeads({ weeks: [week], task })
for (const row of rows) {
  console.log(`\n${row.prompt}\n  picked ${row.pick ?? "none"}: ${row.reason}`)
  if (domain) {
    for (const entry of row.passedOver.filter((entry) => new URL(entry.url).hostname === domain))
      console.log(`  passed over ${new URL(entry.url).pathname} (${entry.code}): ${entry.why}`)
  }
}

if (domain) {
  const picks = weeklyPicks(domain, rows, [])
  const root = new URL("../", import.meta.url)
  const logo = (file: string) => `data:image/png;base64,${readFileSync(new URL(`app/public/email/${file}`, root)).toString("base64")}`
  const email = renderWeeklyEmail(
    {
      api: { domain, name: domain.split(".")[0] },
      category: CATEGORY_LABELS[task] ?? `${task} API`,
      week: { start: week, end: week },
      ...picks,
      newReviews: { count: 0 },
      links: { dashboard: `https://providers.402reviews.xyz/?api=${domain}`, unsubscribe: "https://providers.402reviews.xyz/" },
    },
    { logo: logo("logo.png"), logoDark: logo("logo-dark.png") }
  )
  writeFileSync(new URL("docs/mocks/weekly-email-live.html", root), email.html)
  console.log(`\n${domain}: picked ${picks.picks} of ${picks.tries}\nSubject: ${email.subject}\nPreview: ${email.preview}\nWrote docs/mocks/weekly-email-live.html`)
}
const tokens = rows.reduce((sum, row) => sum + row.inputTokens + row.outputTokens, 0)
console.log(`\n${rows.length} picks, ${tokens} tokens`)
