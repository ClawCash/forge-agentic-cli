import type { Metadata } from "next"
import { cookies } from "next/headers"
import { Alert } from "@/components/arc/alert/alert"
import {
  MerchantShell,
  type NavEntry,
  type NavSection,
} from "@/components/merchant/shell"
import { getLeaderboard } from "@/lib/leaderboard"
import { SITE_URL } from "@/lib/links"
import {
  googleEnabled,
  INVITE_CODE,
  INVITE_COOKIE,
  loadApi,
  loadHeadToHeads,
  loadMe,
  MERCHANT_COOKIE,
  merchantApi,
} from "@/lib/merchant"
import { pointersFor } from "@/lib/merchant-pointers"
import { InviteBar, SeedsChip } from "@/components/merchant/seeds"
import { backdropReviews } from "./review-backdrop"
import { SignIn } from "./sign-in"
import { SignInShowcase } from "./sign-in-showcase"
import { ConnectView } from "./connect-view"
import { InviteView } from "./invite-view"
import { HeadToHeadView } from "./head-to-head-view"
import { AddView, OverviewView, ProfileView, SeedingView, VerifyView } from "./views"

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "402reviews for API providers",
  description:
    "Claim your x402 or MPP API on 402reviews, see every review and what agents ran into, and ask us to seed reviews from real paid calls.",
}

const ADD = "add"
const CONNECT = "connect"
const INVITE = "invite"

export default async function MerchantsPage({
  searchParams,
}: {
  searchParams: Promise<{
    api?: string
    add?: string
    connect?: string
    view?: string
    tab?: string
    domain?: string
    error?: string
    invite?: string
  }>
}) {
  // Views go by ?view=add and ?view=connect: Vercel drops a query key with no
  // value (?add) when it rewrites providers.402reviews.xyz/ to this page. The bare
  // forms still work on /merchants.
  const { api, add, connect, view: asked, tab, domain, error, invite } = await searchParams
  const jar = await cookies()
  const token = jar.get(MERCHANT_COOKIE)?.value
  // An invite code from the link, or kept from it through sign-in.
  const inviteCode = [invite, jar.get(INVITE_COOKIE)?.value]
    .map((code) => code?.trim().toUpperCase())
    .find((code) => code && INVITE_CODE.test(code))
  const [result, google] = await Promise.all([loadMe(token), googleEnabled()])

  if (result.state === "signed-out") {
    const board = await getLeaderboard()
    return (
      <SignIn
        google={google}
        googleFailed={error === "google"}
        showcase={<SignInShowcase reviews={backdropReviews(board)} />}
        {...(inviteCode && {
          title: "You've been invited to 402reviews",
          intro: "Sign in, then claim and verify your API. You and the merchant who invited you both get 5 free endpoint seeds: we pay for real calls to your endpoints and review each one.",
        })}
      />
    )
  }
  if (result.state === "error") {
    return (
      <main style={{ display: "grid", minHeight: "100svh", placeItems: "center", padding: "var(--space-4)" }}>
        <Alert tone="danger" title="Couldn't load your APIs">
          {result.message}. Reload to try again.
        </Alert>
      </main>
    )
  }

  let { me } = result
  // A new merchant from an invite link joins as that invite.
  if (inviteCode && token && !me.invited && me.claims.length === 0) {
    const accepted = await merchantApi("invite/accept", { token, body: { code: inviteCode } })
    if (accepted.status === 200 || accepted.status === 201) me = { ...me, invited: { status: "pending" } }
  }
  const claims = me.claims
  // A domain passed from an API's public page opens the add form with it.
  const wantsInvite = asked === INVITE && !!me.invite
  const wantsConnect = !wantsInvite && (asked === CONNECT || connect !== undefined) && claims.length > 0
  const wantsAdd =
    !wantsConnect &&
    !wantsInvite &&
    (asked === ADD ||
      add !== undefined ||
      claims.length === 0 ||
      (!!domain && !claims.some((claim) => claim.domain === domain)))
  const current = wantsAdd || wantsConnect || wantsInvite
    ? null
    : (claims.find((claim) => claim.domain === (api ?? domain)) ?? claims[0])
  const requests = claims.flatMap((claim) => claim.seeding_requests ?? [])

  const items: NavEntry[] = claims.map((claim) => ({
    id: claim.domain,
    label: claim.domain,
    href: `?api=${encodeURIComponent(claim.domain)}`,
    kind: claim.status === "verified" ? "verified" : "pending",
    removable: true,
  }))
  const sections: NavSection[] = [
    {
      id: "apis",
      heading: "APIs",
      items: [
        ...items,
        { id: ADD, label: "Add an API", href: `?view=${ADD}`, kind: "add" },
      ],
    },
    {
      id: "agent",
      heading: "Your agent",
      items: [
        { id: CONNECT, label: "Fix with your agent", href: `?view=${CONNECT}`, kind: "connect" },
        { id: INVITE, label: "Invite a merchant", href: `?view=${INVITE}`, kind: "invite" },
      ],
    },
  ]
  const verifiedDomains = claims
    .filter((claim) => claim.status === "verified")
    .map((claim) => claim.domain)
  const footer: NavEntry[] = [
    {
      id: "leaderboard",
      label: "402reviews.xyz",
      href: `${SITE_URL}/leaderboard`,
      kind: "external",
    },
  ]

  const firstVerified = claims.find((claim) => claim.status === "verified")
  let view: React.ReactNode
  if (wantsInvite && me.invite) {
    view = (
      <InviteView
        invite={me.invite}
        freeSeeds={me.free_seeds ?? 0}
        seedHref={firstVerified ? `?api=${encodeURIComponent(firstVerified.domain)}&tab=seeding` : null}
      />
    )
  } else if (wantsConnect) {
    view = <ConnectView keys={me.provider_keys ?? []} domains={verifiedDomains} />
  } else if (!current) {
    view = (
      <AddView
        initial={domain ?? ""}
        first={claims.length === 0}
        invited={me.invited?.status === "pending"}
      />
    )
  } else if (current.status !== "verified") {
    view = <VerifyView key={current.domain} claim={current} />
  } else if (tab === "seeding") {
    view = (
      <SeedingView
        key={current.domain}
        claim={current}
        requests={current.seeding_requests ?? []}
        publicUrl={`${SITE_URL}/s/${current.domain}`}
        freeSeeds={me.free_seeds ?? 0}
      />
    )
  } else if (tab === "head-to-head") {
    view = (
      <HeadToHeadView
        key={current.domain}
        claim={current}
        data={await loadHeadToHeads(current.domain, token)}
        publicUrl={`${SITE_URL}/s/${current.domain}`}
      />
    )
  } else if (tab === "profile") {
    view = (
      <ProfileView
        key={current.domain}
        claim={current}
        publicUrl={`${SITE_URL}/s/${current.domain}`}
      />
    )
  } else {
    const data = await loadApi(current.domain)
    view = (
      <OverviewView
        key={current.domain}
        claim={current}
        data={data}
        pointers={pointersFor(data, current.payment_failures ?? [])}
        requests={requests}
        publicUrl={`${SITE_URL}/s/${current.domain}`}
        maxPrice={me.limits.seed_max_price_usd}
        freeSeeds={me.free_seeds ?? 0}
        tour={!me.tour_done}
      />
    )
  }

  // Seeds left sit top right; the bar asks for invites everywhere but the invite page.
  const inviteHref = `?view=${INVITE}`
  return (
    <MerchantShell
      email={me.email}
      banner={me.invite && !wantsInvite ? <InviteBar href={inviteHref} seeds={me.invite.seeds_each} /> : undefined}
      actions={me.invite ? <SeedsChip count={me.free_seeds ?? 0} href={inviteHref} /> : undefined}
      sections={sections}
      footer={footer}
      active={wantsInvite ? INVITE : wantsConnect ? CONNECT : (current?.domain ?? ADD)}
      crumb={
        wantsInvite
          ? "Invite a merchant"
          : wantsConnect
          ? "Fix with your agent"
          : (current?.domain ?? (claims.length ? "Add an API" : "Claim your API"))
      }
    >
      {view}
    </MerchantShell>
  )
}
