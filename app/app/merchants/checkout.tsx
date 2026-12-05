"use client"

import dynamic from "next/dynamic"
import QRCode from "qrcode"
import { type FormEvent, useEffect, useState } from "react"
import { Button } from "@/components/arc/button/button"
import { CopyButton } from "@/components/arc/copy-button/copy-button"
import { Input } from "@/components/arc/input/input"
import SegmentedControl from "@/components/arc/segmented-control/segmented-control"
import type { SeedingRequest } from "@/lib/merchant"
import { act } from "./act"
import styles from "./checkout.module.css"

const DaimoPay = dynamic(() => import("./daimo-pay"), { ssr: false })

type Payment = NonNullable<SeedingRequest["payment"]>
type Method = "wallet" | "qr" | "address"
export type Confirm = (wallet: string, transaction?: string) => Promise<{ ok: boolean; status: number; error?: string }>
type Eip1193 = { request(args: { method: string; params?: unknown[] }): Promise<unknown> }

const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
const BASE_CHAIN_ID = 8453
const BASE_CHAIN = {
  chainId: "0x2105",
  chainName: "Base",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: ["https://mainnet.base.org"],
  blockExplorerUrls: ["https://basescan.org"],
}
const STEPS = {
  connect: "Connect your wallet",
  network: "Switch to Base in your wallet",
  sign: "Approve the payment in your wallet",
  landing: "Waiting for the payment to land on Base",
} as const

const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// USDC's transfer(to, amount), encoded by hand: one call, no library.
function transferData(to: string, atomic: bigint) {
  return `0xa9059cbb${to.slice(2).toLowerCase().padStart(64, "0")}${atomic.toString(16).padStart(64, "0")}`
}

function walletError(error: unknown) {
  const code = (error as { code?: number })?.code
  if (code === 4001) return "You cancelled in your wallet."
  const message = (error as { message?: string })?.message
  return message ? `Your wallet said: ${message}` : "Your wallet couldn't send the payment."
}

// Pays a seeding run three ways: straight from a browser wallet, by scanning
// a QR code with a wallet app, or by copying the address. A wallet payment
// confirms itself; the other two ask which wallet paid.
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
  const atomic = BigInt(Math.round(payment.amount_usd * 1e6))
  const asset = payment.asset_address ?? USDC_BASE
  const uri = `ethereum:${asset}@${BASE_CHAIN_ID}/transfer?address=${payment.pay_to}&uint256=${atomic}`

  const [method, setMethod] = useState<Method>("wallet")
  const [hasWallet, setHasWallet] = useState<boolean | null>(null)
  const [qr, setQr] = useState<string | null>(null)
  const [step, setStep] = useState<keyof typeof STEPS | null>(null)
  const [sent, setSent] = useState<{ from: string; hash: string } | null>(null)
  const [walletProblem, setWalletProblem] = useState<string | null>(null)
  const [wallet, setWallet] = useState("")
  const [transaction, setTransaction] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [others, setOthers] = useState(!payment.daimo)
  const [daimo, setDaimo] = useState<{ session_id: string; client_secret: string } | null>(null)
  const [daimoBusy, setDaimoBusy] = useState(false)
  const [daimoError, setDaimoError] = useState<string | null>(null)
  const agentPrompt = payment.x402_url
    ? `Pay for my 402reviews seeding run with your x402 wallet: ${payment.x402_url} (exactly ${amount} USDC on Base).`
    : null

  // Base Pay: a passkey popup for Coinbase and Base accounts, USDC on Base,
  // no gas. Its result names the paying account; our server then finds that
  // account's transfer on chain, like any other.
  const [baseStep, setBaseStep] = useState<string | null>(null)
  const [baseError, setBaseError] = useState<string | null>(null)
  async function payWithBase() {
    setBaseError(null)
    setBaseStep("Approve the payment in the Base window")
    try {
      const { pay, getPaymentStatus } = await import("@base-org/account/payment/browser")
      const result = await pay({ amount, to: payment.pay_to, telemetry: false })
      if (!result.success) {
        setBaseStep(null)
        setBaseError(("error" in result && String(result.error)) || "The payment didn't go through.")
        return
      }
      setBaseStep(STEPS.landing)
      let sender: string | null = null
      for (let i = 0; i < 40 && !sender; i++) {
        const status = await getPaymentStatus({ id: result.id, telemetry: false })
        if (status.status === "failed") throw new Error(status.message || "The payment failed on Base.")
        if (status.status === "completed" && status.sender) sender = status.sender
        else await sleep(3000)
      }
      if (!sender) throw new Error("The payment is taking a while. Give it a minute, then confirm it below.")
      for (let tries = 0; tries < 30; tries++) {
        const confirmed = await onConfirm(sender)
        if (confirmed.ok) return
        if (confirmed.status !== 402) throw new Error(confirmed.error ?? "We couldn't confirm the payment.")
        await sleep(4000)
      }
      setWallet(sender)
      throw new Error("Your payment is sent, but we haven't seen it on Base yet. Give it a minute, then confirm it below.")
    } catch (failure) {
      setBaseStep(null)
      setBaseError((failure as Error).message || "The payment didn't go through.")
    }
  }

  async function startDaimo() {
    setDaimoBusy(true)
    setDaimoError(null)
    const { ok, data } = await act("seeding_daimo", domain, { id: requestId })
    setDaimoBusy(false)
    if (!ok || !data.session_id) {
      setDaimoError(String(data.error ?? "Couldn't start the checkout. Try another way to pay."))
      return
    }
    setDaimo({ session_id: String(data.session_id), client_secret: String(data.client_secret) })
  }

  // Asks our server to read the checkout back from Daimo until it's paid.
  async function checkDaimo(sessionId: string, tries: number) {
    for (let i = 0; i < tries; i++) {
      const { ok, data } = await act("seeding_daimo_check", domain, { id: requestId, session_id: sessionId })
      if (ok) {
        onPaid()
        return
      }
      if (!/checkout is|less than/.test(String(data.error ?? ""))) break
      await sleep(3000)
    }
  }

  useEffect(() => {
    const found = typeof window !== "undefined" && "ethereum" in window
    setHasWallet(found)
    if (!found) setMethod("qr")
  }, [])

  useEffect(() => {
    let live = true
    QRCode.toString(uri, { type: "svg", margin: 1, errorCorrectionLevel: "M" })
      .then((svg) => live && setQr(svg))
      .catch(() => live && setQr(null))
    return () => {
      live = false
    }
  }, [uri])

  async function payWithWallet() {
    const eth = (window as unknown as { ethereum?: Eip1193 }).ethereum
    if (!eth) {
      setHasWallet(false)
      return
    }
    setWalletProblem(null)
    let from: string
    let hash: string
    try {
      setStep("connect")
      ;[from] = (await eth.request({ method: "eth_requestAccounts" })) as string[]
      setStep("network")
      try {
        await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: BASE_CHAIN.chainId }] })
      } catch (switchError) {
        if ((switchError as { code?: number })?.code !== 4902) throw switchError
        await eth.request({ method: "wallet_addEthereumChain", params: [BASE_CHAIN] })
      }
      setStep("sign")
      hash = (await eth.request({
        method: "eth_sendTransaction",
        params: [{ from, to: asset, data: transferData(payment.pay_to, atomic) }],
      })) as string
    } catch (failure) {
      setStep(null)
      setWalletProblem(walletError(failure))
      return
    }
    setSent({ from, hash })
    setStep("landing")
    // A new payment takes a few seconds to show up on chain; keep asking.
    for (let tries = 0; tries < 45; tries++) {
      const result = await onConfirm(from, hash)
      if (result.ok) return
      if (result.status !== 402) {
        setStep(null)
        setWalletProblem(result.error ?? "We couldn't confirm the payment.")
        return
      }
      await sleep(4000)
    }
    setStep(null)
    setWalletProblem("Your payment is sent, but we haven't seen it on Base yet. Give it a minute, then confirm it below.")
    setWallet(from)
    setTransaction(hash)
  }

  async function confirmManually(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    const result = await onConfirm(wallet.trim(), transaction.trim() || undefined)
    setBusy(false)
    if (!result.ok) setError(result.error ?? "We couldn't confirm the payment. Try again.")
  }

  const manual = (
    <form className={styles.manual} onSubmit={confirmManually}>
      <p className={styles.hint}>Paid? Tell us which wallet paid, so we can find it on Base.</p>
      <Input label="Wallet you paid from" placeholder="0x…" value={wallet} onChange={(event) => setWallet(event.target.value)} spellCheck={false} />
      <Input
        label="Transaction hash, if you have it"
        placeholder="0x…"
        value={transaction}
        onChange={(event) => setTransaction(event.target.value)}
        spellCheck={false}
      />
      <Button type="submit" loading={busy} disabled={!/^0x[0-9a-fA-F]{40}$/.test(wallet.trim())}>
        I&apos;ve paid, start the run
      </Button>
      {error && <p className={styles.error}>{error}</p>}
    </form>
  )

  return (
    <div className={styles.checkout}>
      <div className={styles.total}>
        <span>Total</span>
        <strong>{amount} USDC</strong>
        <small>on Base</small>
      </div>

      {!payment.daimo && (
        <div className={styles.panel}>
          {baseStep ? (
            <p className={styles.step} aria-live="polite">
              <span className={styles.spinner} aria-hidden />
              {baseStep}
            </p>
          ) : (
            <Button onClick={payWithBase}>Pay {amount} USDC with Base</Button>
          )}
          <p className={styles.hint}>With a Coinbase or Base account and a passkey. No gas, and the run starts by itself.</p>
          {baseError && <p className={styles.error}>{baseError}</p>}
          <p className={styles.or}>Or pay another way</p>
        </div>
      )}

      {payment.daimo && (
        <div className={styles.panel}>
          <Button onClick={startDaimo} loading={daimoBusy}>
            Pay {amount} USDC
          </Button>
          <p className={styles.hint}>From any wallet, any chain or token, or straight from an exchange like Coinbase or Binance.</p>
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
          {!others && (
            <button type="button" className={styles.linkButton} onClick={() => setOthers(true)}>
              Other ways to pay
            </button>
          )}
        </div>
      )}

      {others && (
        <SegmentedControl
          label="How to pay"
          fullWidth
          value={method}
          onValueChange={(value) => setMethod(value as Method)}
          options={[
            { value: "wallet", label: "Wallet" },
            { value: "qr", label: "QR code" },
            { value: "address", label: "Address" },
          ]}
        />
      )}

      {others && method === "wallet" && (
        <div className={styles.panel}>
          {hasWallet === false ? (
            <p className={styles.hint}>No browser wallet found here. Scan the QR code with a wallet app, or copy the address.</p>
          ) : step ? (
            <p className={styles.step} aria-live="polite">
              <span className={styles.spinner} aria-hidden />
              {STEPS[step]}
              {sent && step === "landing" && (
                <a href={`https://basescan.org/tx/${sent.hash}`} target="_blank" rel="noreferrer">
                  View on Basescan
                </a>
              )}
            </p>
          ) : (
            <>
              <Button onClick={payWithWallet} disabled={hasWallet === null}>
                Pay {amount} USDC
              </Button>
              <p className={styles.hint}>
                Works with MetaMask, Coinbase Wallet, Rabby and other browser wallets. It pays on Base and needs a little
                ETH there for gas. The run starts by itself once the payment lands.
              </p>
            </>
          )}
          {walletProblem && <p className={styles.error}>{walletProblem}</p>}
          {walletProblem && manual}
        </div>
      )}

      {others && method === "qr" && (
        <div className={styles.panel}>
          <div className={styles.qrRow}>
            {qr ? (
              // The SVG comes from the qrcode library, built from our own payment link.
              <div className={styles.qr} role="img" aria-label={`QR code to pay ${amount} USDC on Base`} dangerouslySetInnerHTML={{ __html: qr }} />
            ) : (
              <div className={styles.qr} aria-hidden />
            )}
            <p className={styles.hint}>
              Scan with a wallet app. It fills in {amount} USDC on Base to {short(payment.pay_to)}. Check both before you
              send.
            </p>
          </div>
          {manual}
        </div>
      )}

      {others && method === "address" && (
        <div className={styles.panel}>
          <dl className={styles.details}>
            <div>
              <dt>Network</dt>
              <dd>Base</dd>
            </div>
            <div>
              <dt>Token</dt>
              <dd>
                USDC <code>{short(asset)}</code>
                <CopyButton value={asset} label="Copy token address" iconOnly />
              </dd>
            </div>
            <div>
              <dt>Amount</dt>
              <dd>
                {amount}
                <CopyButton value={amount} label="Copy amount" iconOnly />
              </dd>
            </div>
            <div>
              <dt>Send to</dt>
              <dd>
                <code className={styles.full}>{payment.pay_to}</code>
                <CopyButton value={payment.pay_to} label="Copy address" iconOnly />
              </dd>
            </div>
          </dl>
          {manual}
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
