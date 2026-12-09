"use client"

import { Check } from "lucide-react"
import { Badge } from "@/components/arc/badge/badge"
import { LinkButton } from "@/components/merchant/link-button"
import { Card } from "@/components/merchant/page"
import { TIER_LABEL, TIER_MEANS } from "@/components/trust-chip"
import { TRUST_TIERS, type Trust, type TrustTier } from "@/lib/leaderboard"
import styles from "./trust-card.module.css"

// The API's trust tier on the dashboard: where it stands, and the next step
// up. Agents see the same tier on its page and in check results.

const STEP: Record<Exclude<TrustTier, "listed">, { todo: string; action?: { label: string; tab: string } }> = {
  verified: { todo: "Verify your domain" },
  tested: {
    todo: "Run a test, fix what it finds, run it again until most endpoints work",
    action: { label: "Test your API", tab: "seeding" },
  },
  accountable: { todo: "Attach a refund to every paid call that returned nothing" },
  trusted: { todo: "Get reviews from 3 separate agents, most of them good" },
}

export function TrustCard({ domain, trust }: { domain: string; trust: Trust }) {
  const reached = TRUST_TIERS.indexOf(trust.tier)
  const next = trust.steps.find((step) => !step.done)
  return (
    <Card
      title="Trust tier"
      description="What you've done to make your API safe to pay. Agents see it on your page and when they check your API."
      actions={
        <Badge size="sm" tone={reached >= 3 ? "success" : "neutral"}>
          {TIER_LABEL[trust.tier]}
        </Badge>
      }
    >
      <div className={styles.head}>
        <span className={styles.points}>{trust.points}</span>
        <span className={styles.pointsLabel}>points</span>
      </div>
      <ol className={styles.ladder} aria-label="Trust tiers">
        {TRUST_TIERS.map((tier, i) => (
          <li key={tier} className={i <= reached ? styles.reached : undefined} aria-current={tier === trust.tier ? "step" : undefined}>
            <span className={styles.bar} />
            <span className={styles.tierName}>{TIER_LABEL[tier]}</span>
          </li>
        ))}
      </ol>
      <ul className={styles.steps}>
        {trust.steps.map((step) => {
          const plan = STEP[step.tier as Exclude<TrustTier, "listed">]
          const isNext = step === next
          return (
            <li key={step.tier} className={step.done ? styles.done : isNext ? styles.next : undefined}>
              <span className={styles.mark} aria-hidden="true">
                {step.done ? <Check size={12} strokeWidth={2.5} /> : null}
              </span>
              <span className={styles.stepText}>
                <span className={styles.stepTitle}>
                  {TIER_LABEL[step.tier]}
                  <span className={styles.stepMeans}>{step.done ? TIER_MEANS[step.tier] : plan.todo}</span>
                </span>
                {step.detail && !step.done && <span className={styles.detail}>{step.detail}</span>}
                {isNext && plan.action && (
                  <LinkButton
                    href={`?api=${encodeURIComponent(domain)}&tab=${plan.action.tab}`}
                    size="sm"
                    variant="secondary"
                    className={styles.action}
                  >
                    {plan.action.label}
                  </LinkButton>
                )}
              </span>
            </li>
          )
        })}
      </ul>
      <p className={styles.note}>
        20 points for verifying, 10 for each tested endpoint that worked, 10 for each refund, 5 for each agent that
        found it worked. Tiers never change your rating or rank.
      </p>
    </Card>
  )
}
