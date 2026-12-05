"use client"

import dynamic from "next/dynamic"
import { useState } from "react"
import { Button } from "@/components/arc/button/button"
import { CopyButton } from "@/components/arc/copy-button/copy-button"
import type { SeedingRequest } from "@/lib/merchant"
import { act } from "./act"
import styles from "./checkout.module.css"

type Payment = NonNullable<SeedingRequest["payment"]>
export type Confirm = (wallet: string, transaction?: string) => Promise<{ ok: boolean; status: number; error?: string }>

const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
// The wallet stack loads only here, on the pay step.
const WalletPay = dynamic(() => import("./wallet-pay"), {
  ssr: false,
  loading: () => <Button disabled>Loading wallets…</Button>,
})
const DaimoPay = dynamic(() => import("./daimo-pay"), { ssr: false })
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// Pays a seeding run: connect a wallet and approve one USDC transfer on Base,
// or hand an agent the x402 link. Either way the run starts by itself.
export function Checkout({
  payment,
  onConfirm,
  domain,
  requestId,
  onPaid,
}: {
  payment: Payment
  onConfirm: Confirm
  domain: string
  requestId: string
  onPaid: () => void
}) {
  const amount = payment.amount_usd.toFixed(2)
  const asset = (payment.asset_address ?? USDC_BASE) as `0x${string}`
  const [daimo, setDaimo] = useState<{ session_id: string; client_secret: string } | null>(null)
  const [daimoError, setDaimoError] = useState<string | null>(null)
  const agentPrompt = payment.x402_url
    ? `Pay for my 402reviews seeding run with your x402 wallet: ${payment.x402_url} (exactly ${amount} USDC on Base).`
    : null

  async function startDaimo() {
    setDaimoError(null)
    const { ok, data } = await act("seeding_daimo", domain, { id: requestId })
    if (!ok || !data.session_id) {
      setDaimoError(String(data.error ?? "Couldn't start the checkout."))
      return
    }
    setDaimo({ session_id: String(data.session_id), client_secret: String(data.client_secret) })
  }

  async function checkDaimo(sessionId: string, tries: number) {
    for (let i = 0; i < tries; i++) {
      const { ok, data } = await act("seeding_daimo_check", domain, { id: requestId, session_id: sessionId })
      if (ok) return onPaid()
      if (!/checkout is|less than/.test(String(data.error ?? ""))) return
      await sleep(3000)
    }
  }

  return (
    <div className={styles.checkout}>
      <div className={styles.total}>
        <span>Total</span>
        <strong>{amount} USDC</strong>
        <small>on Base</small>
      </div>

      <WalletPay amount={amount} payTo={payment.pay_to as `0x${string}`} asset={asset} onConfirm={onConfirm} />

      {payment.daimo && (
        <div className={styles.panel}>
          <button type="button" className={styles.linkButton} onClick={startDaimo}>
            Pay from another chain or an exchange
          </button>
          {daimoError && <p className={styles.error}>{daimoError}</p>}
          {daimo && (
            <DaimoPay
              sessionId={daimo.session_id}
              clientSecret={daimo.client_secret}
              onDone={() => void checkDaimo(daimo.session_id, 40)}
              onClose={() => {
                void checkDaimo(daimo.session_id, 2)
                setDaimo(null)
              }}
            />
          )}
        </div>
      )}

      {agentPrompt && (
        <div className={styles.agent}>
          <p className={styles.hint}>
            <strong>Paying with an agent?</strong> Give it this link. It pays with its own x402 wallet and the run starts at
            once.
          </p>
          <div className={styles.agentLink}>
            <code className={styles.full}>{payment.x402_url}</code>
            <CopyButton value={agentPrompt} label="Copy for your agent" iconOnly />
          </div>
        </div>
      )}
    </div>
  )
}
