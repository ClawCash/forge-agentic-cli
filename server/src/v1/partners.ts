// Wallets and tools that send their users' reviews back to 402reviews. A
// review paid from one of a partner's published wallets is tagged with the
// partner. The addresses are public on-chain, so anyone can check the tag
// against a review's payment. Tagging never changes how a review counts.
export interface Partner {
  id: string
  name: string
  url: string
  wallets: string[]
}

export const PARTNERS: Partner[] = [
  {
    id: "frames",
    name: "Frames",
    url: "https://frames.ag",
    // The shared wallets Frames pays sellers from: Base and Tempo, then Solana.
    wallets: [
      "0xe62923133a417cEe4241677865Ed5a63F44F4B54",
      "2DaBonP27dnavQ3AXoDAwnXyKyGBC2DPse24xaCYu7th",
    ],
  },
]

// Reviews store EVM wallets in lowercase and Solana ones as they are.
const normal = (wallet: string) =>
  wallet.startsWith("0x") ? wallet.toLowerCase() : wallet

const BY_WALLET = new Map(
  PARTNERS.flatMap((partner) =>
    partner.wallets.map((wallet) => [normal(wallet), partner] as const)
  )
)

export function partnerOf(row: { wallet: string }) {
  const partner = BY_WALLET.get(normal(row.wallet))
  return partner ? { id: partner.id, name: partner.name, url: partner.url } : null
}
