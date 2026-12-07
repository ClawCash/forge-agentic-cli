import Anthropic from "@anthropic-ai/sdk"
import type { Notify, SendEmail } from "../v1/accounts.ts"
import { SEED_WALLETS } from "../v1/seed.ts"
import type { ApiReviewStore } from "../v1/store.ts"
import { assertPublicHttps, type ReadTerms } from "../v1/terms.ts"
import { seedingTools } from "./tools.ts"
import { seedingWallet, usdcBalance } from "./wallet.ts"
import { seedingWorker } from "./worker.ts"

// Follows up to 3 redirects, checking each hop is a public https address.
export async function fetchPublic(url: string, init: RequestInit = {}) {
  let current = url
  for (let hop = 0; hop < 4; hop++) {
    await assertPublicHttps(current)
    const response = await fetch(current, { ...init, redirect: "manual" })
    const next = response.headers.get("location")
    if (response.status < 300 || response.status >= 400 || !next) return response
    current = new URL(next, current).toString()
  }
  throw new Error("Too many redirects")
}

// Starts the seeding agent when everything it needs is set; otherwise says
// what's missing and leaves seeding requests queued.
export function seedingFromEnv(
  env: Record<string, string | undefined>,
  deps: {
    store: ApiReviewStore
    readTerms: ReadTerms
    baseUrl: string
    notify?: Notify | null
    sendEmail?: SendEmail | null
  }
) {
  const needed = {
    SEED_WALLET_PRIVATE_KEY: env.SEED_WALLET_PRIVATE_KEY,
    ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY,
    SEED_AGENT_ID: env.SEED_AGENT_ID,
    SEED_ENVIRONMENT_ID: env.SEED_ENVIRONMENT_ID,
    SEED_REVIEWER_KEY: env.SEED_REVIEWER_KEY,
  }
  const missing = Object.entries(needed)
    .filter(([, value]) => !value)
    .map(([name]) => name)
  if (missing.length > 0) {
    console.warn(`seeding agent is off; set ${missing.join(", ")}`)
    return null
  }
  const wallet = seedingWallet(needed.SEED_WALLET_PRIVATE_KEY as string)
  const balanceUsd = usdcBalance(wallet.address, env.BASE_RPC_URL)
  if (!SEED_WALLETS.has(wallet.address)) {
    console.error(
      `seeding agent is off: its wallet ${wallet.address} isn't on the public seed-wallet list in server/src/v1/seed.ts, so its reviews wouldn't be labelled as seeded`
    )
    return null
  }
  const runTool = seedingTools({
    store: deps.store,
    readTerms: deps.readTerms,
    payer: wallet.payer,
    reviewsApi: env.SEED_REVIEWS_API ?? deps.baseUrl,
    reviewerKey: needed.SEED_REVIEWER_KEY as string,
    fetchPublic,
    dailyCapUsd: Number(env.SEED_DAILY_CAP_USD ?? 20),
    balanceUsd,
  })
  console.log(`seeding agent is on, paying from ${wallet.address}`)
  return seedingWorker({
    store: deps.store,
    client: new Anthropic({ apiKey: needed.ANTHROPIC_API_KEY }),
    agentId: needed.SEED_AGENT_ID as string,
    environmentId: needed.SEED_ENVIRONMENT_ID as string,
    runTool,
    notify: deps.notify,
    sendEmail: deps.sendEmail,
    budgetPerEndpointUsd: Number(env.SEED_BUDGET_PER_ENDPOINT_USD ?? 2),
    balanceUsd,
    walletAddress: wallet.address,
  })
}
