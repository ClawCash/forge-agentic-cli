"use client"

import "@rainbow-me/rainbowkit/styles.css"
import {
  connectorsForWallets,
  darkTheme,
  lightTheme,
  RainbowKitProvider,
  useAccountModal,
  useConnectModal,
} from "@rainbow-me/rainbowkit"
import {
  baseAccount,
  coinbaseWallet,
  injectedWallet,
  metaMaskWallet,
  rabbyWallet,
  rainbowWallet,
  walletConnectWallet,
} from "@rainbow-me/rainbowkit/wallets"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { erc20Abi, parseUnits } from "viem"
import { createConfig, http, useAccount, useSwitchChain, useWriteContract, WagmiProvider } from "wagmi"
import { base } from "wagmi/chains"
import { Button } from "@/components/arc/button/button"
import type { Confirm } from "./checkout"
import styles from "./checkout.module.css"

// Phone wallets over WalletConnect need a project ID from Reown. Without one,
// the picker shows browser wallets, Coinbase Wallet and Base Account.
const projectId = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID
const connectors = connectorsForWallets(
  [
    {
      groupName: "Wallets",
      wallets: projectId
        ? [metaMaskWallet, coinbaseWallet, baseAccount, rainbowWallet, rabbyWallet, walletConnectWallet, injectedWallet]
        : [injectedWallet, coinbaseWallet, baseAccount, rabbyWallet],
    },
  ],
  { appName: "402reviews", projectId: projectId ?? "402reviews" }
)
const config = createConfig({ chains: [base], connectors, transports: { [base.id]: http() }, ssr: false })
const queryClient = new QueryClient()
const theme = {
  lightMode: lightTheme({ accentColor: "#111111", borderRadius: "medium", fontStack: "system" }),
  darkMode: darkTheme({ accentColor: "#f2f2f2", accentColorForeground: "#111111", borderRadius: "medium", fontStack: "system" }),
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`

type Props = { amount: string; payTo: `0x${string}`; asset: `0x${string}`; onConfirm: Confirm }

function Pay({ amount, payTo, asset, onConfirm }: Props) {
  const { address, isConnected, chainId } = useAccount()
  const { openConnectModal } = useConnectModal()
  const { openAccountModal } = useAccountModal()
  const { switchChainAsync } = useSwitchChain()
  const { writeContractAsync } = useWriteContract()
  const [wantPay, setWantPay] = useState(false)
  const [step, setStep] = useState<string | null>(null)
  const [hash, setHash] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function pay() {
    setError(null)
    if (!isConnected || !address) {
      setWantPay(true)
      openConnectModal?.()
      return
    }
    setWantPay(false)
    try {
      if (chainId !== base.id) {
        setStep("Switch to Base in your wallet")
        await switchChainAsync({ chainId: base.id })
      }
      setStep("Approve the payment in your wallet")
      const sent = await writeContractAsync({
        address: asset,
        abi: erc20Abi,
        functionName: "transfer",
        args: [payTo, parseUnits(amount, 6)],
        chainId: base.id,
      })
      setHash(sent)
      setStep("Confirming your payment on Base")
      // Our server finds the transfer from this wallet on chain, then queues
      // the run. A new payment takes a few seconds to show up.
      for (let tries = 0; tries < 45; tries++) {
        const result = await onConfirm(address)
        if (result.ok) return
        if (result.status !== 402) throw new Error(result.error ?? "We couldn't confirm the payment.")
        await sleep(4000)
      }
      throw new Error("Your payment is sent, but Base hasn't shown it yet. Refresh in a minute.")
    } catch (failure) {
      setStep(null)
      const message = (failure as { shortMessage?: string; message?: string })
      setError(/reject|denied|cancel/i.test(message.message ?? "") ? "You cancelled in your wallet." : message.shortMessage ?? message.message ?? "The payment didn't go through.")
    }
  }

  // Connecting is the first click; paying continues once the wallet is in.
  useEffect(() => {
    if (wantPay && isConnected) void pay()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantPay, isConnected])

  return (
    <div className={styles.panel}>
      {step ? (
        <p className={styles.step} aria-live="polite">
          <span className={styles.spinner} aria-hidden />
          {step}
          {hash && (
            <a href={`https://basescan.org/tx/${hash}`} target="_blank" rel="noreferrer">
              View on Basescan
            </a>
          )}
        </p>
      ) : (
        <Button onClick={pay}>Pay {amount} USDC</Button>
      )}
      {isConnected && address && !step ? (
        <p className={styles.hint}>
          Paying from {short(address)}.{" "}
          <button type="button" className={styles.linkButton} onClick={openAccountModal}>
            Change wallet
          </button>
        </p>
      ) : (
        !step && <p className={styles.hint}>Connect any wallet with USDC on Base. The run starts by itself once you&apos;ve paid.</p>
      )}
      {error && <p className={styles.error}>{error}</p>}
    </div>
  )
}

// RainbowKit's connect window and one USDC transfer, loaded only on the pay step.
export default function WalletPay(props: Props) {
  return (
    <WagmiProvider config={config}>
      <QueryClientProvider client={queryClient}>
        <RainbowKitProvider theme={theme} modalSize="compact" appInfo={{ appName: "402reviews" }}>
          <Pay {...props} />
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
  )
}
