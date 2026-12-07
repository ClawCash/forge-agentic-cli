import { randomInt } from "node:crypto"
import { getDomain } from "tldts"
import type { SeedCredit } from "./store.ts"

// Free endpoint seeds. One covers a whole endpoint in a seeding run: the run
// fee and every call the agent makes to it. Merchants earn them by inviting
// other merchants, and a new merchant gets a few for their first run.

// What an invite earns each side, once the new merchant verifies a domain of
// their own with a live paid endpoint.
export const INVITE_SEEDS = 5
// How many invites can earn seeds for one inviter.
export const MAX_REWARDED_INVITES = 10
// What a newly verified merchant gets, unless SEED_WELCOME_CREDITS says
// otherwise. Zero turns it off.
export const DEFAULT_WELCOME_SEEDS = 3

// The site a host belongs to, so api.acme.com and docs.acme.com count as one
// and two apps on onrender.com count as two.
export const siteOf = (host: string) =>
  getDomain(host, { allowPrivateDomains: true }) ?? host

export const seedBalance = (rows: SeedCredit[]) =>
  rows.reduce((sum, row) => sum + row.endpoints, 0)

// The ledger row a seeding run's free endpoints are taken in.
export const runCreditId = (requestId: string) => `run:${requestId}`

// Eight letters and digits that read clearly aloud.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
export const newInviteCode = () =>
  Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("")
export const INVITE_CODE = /^[A-HJ-NP-Z2-9]{8}$/

// Marks which endpoints free seeds cover, the priciest first, so the seeds
// save as much as they can.
export function applySeeds<T extends { url: string; priceUsd: number }>(
  endpoints: T[],
  available: number
): (Omit<T, "free"> & { free?: boolean })[] {
  const covered = new Set(
    [...endpoints]
      .sort((a, b) => b.priceUsd - a.priceUsd)
      .slice(0, Math.max(0, available))
      .map((endpoint) => endpoint.url)
  )
  return endpoints.map(({ free: _, ...endpoint }: T & { free?: boolean }) =>
    covered.has(endpoint.url) ? { ...endpoint, free: true } : endpoint
  )
}
