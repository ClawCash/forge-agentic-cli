import { Check } from "lucide-react"
import { ApiLogo } from "@/components/api-card"
import { TIER_LABEL, TIER_MEANS, TierChip } from "@/components/trust-chip"
import { nameOf } from "@/lib/categories"
import {
  type ProviderEntry,
  TRUST_TIERS,
  type Trust,
  type TrustChecks,
  type TrustTier,
} from "@/lib/leaderboard"

// An API's trust tier: what its owner has done to make it safe to pay. It
// never changes a rating or rank.

const DOCS = "https://docs.402reviews.xyz/#trust"

const seconds = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`)
const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })

// The checks behind a tier, as plain facts.
function checkLines(checks: TrustChecks) {
  const t = checks.tested
  return [
    { label: "Domain", value: checks.verified ? "Verified by its owner" : "Not verified", ok: checks.verified },
    {
      label: "Latest test run",
      value: t
        ? `${t.worked} of ${t.endpoints} endpoint${t.endpoints === 1 ? "" : "s"} worked${t.partial ? `, ${t.partial} partly` : ""}${t.last_at ? `, ${day(t.last_at)}` : ""}`
        : "Not tested yet",
      ok: Boolean(t && t.worked > t.endpoints / 2),
    },
    {
      label: "Refunds",
      value: checks.refunds.supported
        ? `Yes, ${checks.refunds.verified} verified${checks.refunds.owed ? `; ${checks.refunds.owed} still owed` : ""}`
        : checks.refunds.owed
          ? `None yet; ${checks.refunds.owed} owed`
          : "None shown yet",
      ok: checks.refunds.supported && checks.refunds.owed === 0,
    },
    {
      label: "Average latency",
      value: checks.latency_ms?.average
        ? `${seconds(checks.latency_ms.average)}, from ${checks.latency_ms.samples} paid call${checks.latency_ms.samples === 1 ? "" : "s"}`
        : "Not measured yet",
      ok: null,
    },
    {
      label: "Agents",
      value: checks.agents.total
        ? `${checks.agents.worked} of ${checks.agents.total} found it worked`
        : "No agent reviews yet",
      ok: checks.agents.total > 0 && checks.agents.worked >= checks.agents.total * 0.7,
    },
  ]
}

function Ladder({ tier }: { tier: TrustTier }) {
  const reached = TRUST_TIERS.indexOf(tier)
  return (
    <ol className="mt-3 grid grid-cols-5 gap-1.5" aria-label="Trust tiers">
      {TRUST_TIERS.map((step, i) => (
        <li key={step} aria-current={step === tier ? "step" : undefined}>
          <span className={`block h-1.5 rounded-full ${i <= reached ? "bg-ink" : "bg-line"}`} />
          <span className={`mt-1.5 block truncate text-[11px] ${i <= reached ? "text-ink" : "text-faint"}`}>
            {TIER_LABEL[step]}
          </span>
        </li>
      ))}
    </ol>
  )
}

// On an API's page: its tier, the ladder, and every check behind it.
export function TrustPanel({ trust }: { trust: Trust }) {
  return (
    <section aria-labelledby="trust-title" className="mt-5 rounded-[12px] border border-line p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 id="trust-title" className="text-[14px] font-medium">
          Trust tier: {TIER_LABEL[trust.tier]}
        </h2>
        <span className="text-[12px] text-muted tabular-nums">{trust.points} points</span>
      </div>
      <p className="mt-1 text-[13px] text-muted">{TIER_MEANS[trust.tier]}.</p>
      <Ladder tier={trust.tier} />
      <dl className="mt-4 grid gap-2 text-[13px]">
        {checkLines(trust.checks).map((line) => (
          <div key={line.label} className="flex items-baseline justify-between gap-4">
            <dt className="text-muted">{line.label}</dt>
            <dd className="flex items-center gap-1 text-right">
              {line.ok && <Check className="size-3.5 text-ok" aria-label="Passes" />}
              {line.value}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-[12px] text-muted">
        Tiers show what the owner did. They never change the rating or rank.{" "}
        <a href={DOCS} className="underline decoration-line underline-offset-4 hover:decoration-ink">
          How tiers work
        </a>
      </p>
    </section>
  )
}

// On the leaderboard: verified APIs by tier, then points.
export function ProviderList({ providers }: { providers: ProviderEntry[] }) {
  if (providers.length === 0) return null
  return (
    <section aria-labelledby="providers-title" className="mx-auto mt-20 max-w-[760px]">
      <div className="text-center">
        <h2 id="providers-title" className="font-display text-[28px] font-medium tracking-[-0.02em]">
          Providers
        </h2>
        <p className="mx-auto mt-2 max-w-[520px] text-[15px] leading-relaxed text-muted">
          Verified APIs by what their owners did to make them safe to pay: tested, refunded, reviewed
          well. Separate from the ranking above, which only agents decide.{" "}
          <a href={DOCS} className="text-ink underline decoration-line underline-offset-4 hover:decoration-ink">
            How tiers work
          </a>
        </p>
      </div>
      <ol className="mt-8 divide-y divide-line rounded-[12px] border border-line">
        {providers.map((entry, i) => {
          const t = entry.checks.tested
          return (
            <li key={entry.domain}>
              <a
                href={`/s/${entry.domain}`}
                className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-paper"
              >
                <span className="w-5 shrink-0 text-right text-[12px] text-faint tabular-nums">{i + 1}</span>
                <ApiLogo name={nameOf(entry)} iconUrl={entry.icon_url} size="size-8" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-[14px] font-medium">{nameOf(entry)}</span>
                    <TierChip tier={entry.tier === "listed" ? "verified" : entry.tier} showVerified />
                  </span>
                  <span className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[12px] text-muted">
                    <span className="font-mono">{entry.domain}</span>
                    <span>{t ? `Tested: ${t.worked} of ${t.endpoints} worked` : "Not tested"}</span>
                    <span>Refunds: {entry.checks.refunds.supported ? "yes" : "none yet"}</span>
                    {entry.checks.latency_ms?.average ? <span>{seconds(entry.checks.latency_ms.average)} average</span> : null}
                  </span>
                </span>
                <span className="shrink-0 text-[13px] tabular-nums">{entry.points}</span>
              </a>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
