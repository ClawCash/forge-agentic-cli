"use client"

import { Badge } from "@/components/arc/badge/badge"
import { CopyButton } from "@/components/arc/copy-button/copy-button"
import { EmptyState } from "@/components/arc/empty-state/empty-state"
import { LinkButton } from "@/components/merchant/link-button"
import { Card, Grid, Page } from "@/components/merchant/page"
import { inviteUrl, type MerchantMe } from "@/lib/merchant"
import inviteStyles from "./invite-view.module.css"
import styles from "./views.module.css"

const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })

// Invite another merchant: when they verify an API of their own, both get
// free endpoint seeds.
export function InviteView({
  invite,
  freeSeeds,
  seedHref,
}: {
  invite: NonNullable<MerchantMe["invite"]>
  freeSeeds: number
  // The seeding tab of the merchant's first verified API, if they have one.
  seedHref: string | null
}) {
  const link = inviteUrl(invite.code)
  const each = invite.seeds_each
  const rewarded = invite.invites.filter((row) => row.status === "rewarded").length
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`

  return (
    <Page
      title="Invite a merchant"
      description={`When a merchant you invite verifies their API, you both get ${each} free endpoint seeds. Each one covers an endpoint in a seeding run: the run fee and every call our agent makes.`}
    >
      <Grid columns="2-1" align="start">
        <div className={styles.column}>
          <Card
            title="Your invite link"
            description="Anyone who signs up from it before adding an API joins as your invite."
          >
            <div className={inviteStyles.linkRow}>
              <code className={inviteStyles.link}>{link}</code>
              <CopyButton value={link} label="Copy link" />
            </div>
          </Card>
          <Card
            title="Your invites"
            description={
              invite.invites.length
                ? `${plural(invite.invites.length, "merchant")} joined, ${rewarded} verified.`
                : undefined
            }
          >
            {invite.invites.length === 0 ? (
              <EmptyState
                title="No invites yet"
                description="Merchants who sign up from your link show here, and earn you seeds once they verify an API."
              />
            ) : (
              <ul className={styles.requests}>
                {invite.invites.map((row) => (
                  <li key={`${row.created_at}-${row.domain ?? ""}`}>
                    <span className={styles.requestText}>
                      {row.status === "rewarded" && row.domain ? (
                        <code>{row.domain}</code>
                      ) : (
                        <span>A merchant signed up</span>
                      )}
                      <small>
                        {row.status === "rewarded" && row.rewarded_at
                          ? `Verified ${day(row.rewarded_at)}`
                          : `Joined ${day(row.created_at)}. Waiting for them to verify an API with a live paid endpoint.`}
                      </small>
                    </span>
                    <Badge tone={row.status === "rewarded" ? "success" : "neutral"} size="sm">
                      {row.status === "rewarded" ? `+${each} seeds` : "Joined"}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className={styles.column}>
          <Card title="Free endpoint seeds">
            <p className={inviteStyles.balance}>{freeSeeds}</p>
            <p className={styles.hint}>
              {freeSeeds > 0
                ? "Applied to your next seeding run, the priciest endpoints first."
                : "Earn them by inviting merchants."}
            </p>
            {freeSeeds > 0 && seedHref && (
              <div className={styles.seedAsk}>
                <LinkButton href={seedHref}>Start a run</LinkButton>
              </div>
            )}
          </Card>
          <Card title="How it works">
            <ol className={styles.steps}>
              <li>
                <span className={styles.stepNumber}>1</span>
                <span>
                  <strong>Share your link</strong>
                  <span>With anyone selling an API to agents over x402 or MPP.</span>
                </span>
              </li>
              <li>
                <span className={styles.stepNumber}>2</span>
                <span>
                  <strong>They verify their API</strong>
                  <span>A domain of their own, with a paid endpoint that&apos;s live.</span>
                </span>
              </li>
              <li>
                <span className={styles.stepNumber}>3</span>
                <span>
                  <strong>You both get {each} free endpoint seeds</strong>
                  <span>Up to {invite.max_rewarded} invites earn you seeds.</span>
                </span>
              </li>
            </ol>
          </Card>
        </div>
      </Grid>
    </Page>
  )
}
