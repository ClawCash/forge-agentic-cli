// The wallets the 402reviews team pays from, the seeding agent's included.
// Their reviews are real paid calls, and are always labelled as ours. These
// addresses are public on-chain, so anyone can check the label against a
// review's payment. SEED_WALLETS_EXTRA adds addresses for local testing.
export const SEED_WALLETS = new Set(
  [
    "0x04d193a332f38980ec9a5ec87789009ab55b5dde",
    "0x26eb3ad54c12fc7133a2b2b6eddc0692d94ebcea",
    // The seeding agent (server/src/seeding), paying on Base.
    "0xa076f02e715037e2115c3cd7b227d27344546c40",
    ...(process.env.SEED_WALLETS_EXTRA ?? "").split(","),
  ]
    .map((wallet) => wallet.trim().toLowerCase())
    .filter((wallet) => /^0x[0-9a-f]{40}$/.test(wallet))
)

export const isSeeded = (row: { wallet: string }) =>
  SEED_WALLETS.has(row.wallet.toLowerCase())
