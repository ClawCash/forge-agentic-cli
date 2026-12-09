import { ShieldCheck } from "lucide-react"
import type { TrustTier } from "@/lib/leaderboard"

// The names and meanings of trust tiers: what an API's owner has done to make
// it safe to pay. They never change a rating or rank.

export const TIER_LABEL: Record<TrustTier, string> = {
  listed: "Listed",
  verified: "Verified",
  tested: "Tested",
  accountable: "Accountable",
  trusted: "Trusted",
}

export const TIER_MEANS: Record<TrustTier, string> = {
  listed: "Agents have reviewed it",
  verified: "The owner proved they control the domain",
  tested: "Most endpoints worked in its latest test run",
  accountable: "Every paid call that returned nothing was refunded",
  trusted: "Three or more agents reviewed it, most found it worked",
}

// A small chip for the tiers past Verified, next to an API's name. Verified
// alone already has its badge.
export function TierChip({ tier, showVerified = false }: { tier: TrustTier; showVerified?: boolean }) {
  if (tier === "listed" || (tier === "verified" && !showVerified)) return null
  const top = tier === "accountable" || tier === "trusted"
  return (
    <span
      title={`${TIER_LABEL[tier]}: ${TIER_MEANS[tier]}`}
      className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] leading-4 font-medium ${
        top ? "border-ok/30 bg-ok/10 text-ok" : "border-line text-muted"
      }`}
    >
      <ShieldCheck className="size-3" aria-hidden="true" />
      {TIER_LABEL[tier]}
    </span>
  )
}
