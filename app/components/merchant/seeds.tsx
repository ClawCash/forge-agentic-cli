// Free seeds at a glance: a count in the top bar, and a thin bar inviting
// friends to earn more.

import { ArrowRight, Gift, Sprout } from "lucide-react"
import Link from "next/link"
import { Tooltip } from "@/components/arc/tooltip/tooltip"
import styles from "./seeds.module.css"

/** How many free endpoint seeds are left, top right. */
export function SeedsChip({ count, href }: { count: number; href: string }) {
  const label = `${count} free seed${count === 1 ? "" : "s"}`
  return (
    <Tooltip side="bottom" content="Each covers one endpoint's run fee and calls">
      <Link href={href} className={styles.chip} data-empty={count === 0 || undefined} aria-label={label}>
        <Sprout size={14} strokeWidth={2} aria-hidden="true" />
        <strong>{count}</strong>
        <span className={styles.chipWord}>free seed{count === 1 ? "" : "s"}</span>
      </Link>
    </Tooltip>
  )
}

/** A thin bar over the top bar: invite friends, both sides get seeds. */
export function InviteBar({ href, seeds }: { href: string; seeds: number }) {
  return (
    <Link href={href} className={styles.bar}>
      <Gift size={14} strokeWidth={2} aria-hidden="true" />
      <span>Invite your friends to earn free seeds</span>
      <span className={styles.gain} aria-label={`${seeds} each`}>
        +{seeds}
        <Sprout size={12} strokeWidth={2} aria-hidden="true" />
      </span>
      <ArrowRight className={styles.arrow} size={14} strokeWidth={2} aria-hidden="true" />
    </Link>
  )
}
