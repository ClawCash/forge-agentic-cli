import { ExactEvmScheme } from "@x402/evm/exact/client"
import { createSIWxClientExtension } from "@x402/extensions/sign-in-with-x"
import { wrapFetchWithPayment, x402Client, x402HTTPClient } from "@x402/fetch"
import type { Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { BASE } from "../v1/chains.ts"
import type { Payer } from "./tools.ts"

// The seeding wallet: pays x402 calls in USDC on Base, and signs in to file
// the reviews those payments back. Its address is on the public seed-wallet
// list, so every review it files is labelled "seeded by 402reviews".
export function seedingWallet(privateKey: string, fetcher: typeof fetch = fetch) {
  const account = privateKeyToAccount(privateKey as Hex)

  function httpClient(maxAtomic: bigint) {
    const client = new x402Client()
      .register(BASE, new ExactEvmScheme(account))
      // Only Base, and never more than the provider was quoted.
      .registerPolicy((_version, requirements) =>
        requirements.filter(
          (requirement) =>
            requirement.network === BASE &&
            /^\d+$/.test(String(requirement.amount)) &&
            BigInt(requirement.amount) <= maxAtomic
        )
      )
    client.registerExtension(createSIWxClientExtension({ signers: [account] }))
    return new x402HTTPClient(client)
  }

  const payer: Payer = {
    paying(maxAtomic) {
      const http = httpClient(maxAtomic)
      return {
        fetch: wrapFetchWithPayment(fetcher, http),
        settlement(response) {
          if (!response.headers.get("payment-response")) return null
          try {
            const settle = http.getPaymentSettleResponse((name) =>
              response.headers.get(name)
            )
            return settle?.success ? { transaction: settle.transaction } : null
          } catch {
            return null
          }
        },
      }
    },
    // A cap of zero: it answers sign-in challenges and can never pay.
    proving: wrapFetchWithPayment(fetcher, httpClient(0n)),
  }
  return { address: account.address.toLowerCase(), payer }
}
