import { createHmac, timingSafeEqual } from "node:crypto"
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from "@x402/core/http"
import { type FacilitatorClient, x402ResourceServer } from "@x402/core/server"
import type { Network, PaymentPayload } from "@x402/core/types"
import { ExactEvmScheme } from "@x402/evm/exact/server"
import { BASE, USDC_BASE } from "./chains.ts"
import type { SeedingRequest } from "./store.ts"

// Two more ways to pay for a seeding run, beside sending USDC and confirming:
// an x402 payment, for agents, and a Daimo checkout, for people. Both end in
// the same SeedingPayment, which is checked once and queues the run.

// PayAI's facilitator settles x402 on Base with no account or API key.
export const DEFAULT_SEED_FACILITATOR = "https://facilitator.payai.network"

export type SeedingPayment = {
  wallet: string | null
  reference: string
  transaction: string
  paidAt: Date
}

type Reply = {
  status: number
  headers: Record<string, string>
  body: Record<string, unknown>
}

const referenceFor = (transaction: string) => `${BASE}:${transaction.toLowerCase()}`

// The run's price as one x402 payment: exact USDC on Base to our payout
// address. The facilitator verifies and settles it, so the payment is final
// before the run is queued.
export function x402Checkout(facilitator: FacilitatorClient) {
  const server = new x402ResourceServer(facilitator).register(
    BASE as Network,
    new ExactEvmScheme()
  )
  let ready: Promise<void> | null = null
  const init = () =>
    (ready ??= server.initialize().catch((error) => {
      ready = null
      throw error
    }))

  async function requirements(request: SeedingRequest) {
    await init()
    return server.buildPaymentRequirements({
      scheme: "exact",
      payTo: request.payTo as string,
      price: `$${(request.priceUsd as number).toFixed(2)}`,
      network: BASE as Network,
      maxTimeoutSeconds: 300,
    })
  }

  return {
    async pay(
      request: SeedingRequest,
      resourceUrl: string,
      header: string | undefined
    ): Promise<{ paid: SeedingPayment; headers: Record<string, string> } | Reply> {
      const accepts = await requirements(request)
      const endpoints = request.endpoints.length
      const resource = {
        url: resourceUrl,
        description: `402reviews automated reviews: our agent pays for real calls to ${endpoints} endpoint${endpoints === 1 ? "" : "s"} on ${request.domain} and publishes an honest review of each.`,
        mimeType: "application/json",
      }
      const unpaid = async (error?: string): Promise<Reply> => {
        const required = await server.createPaymentRequiredResponse(accepts, resource, error)
        return {
          status: 402,
          headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(required) },
          body: required as unknown as Record<string, unknown>,
        }
      }
      if (!header) return unpaid()
      let payload: PaymentPayload
      try {
        payload = decodePaymentSignatureHeader(header)
      } catch {
        return unpaid("The payment header couldn't be read")
      }
      const match = server.findMatchingRequirements(accepts, payload)
      if (!match) return unpaid("This payment doesn't match the run's price or address")
      const verified = await server.verifyPayment(payload, match)
      if (!verified.isValid) {
        return unpaid(verified.invalidMessage ?? verified.invalidReason ?? "The payment didn't verify")
      }
      const settled = await server.settlePayment(payload, match)
      if (!settled.success || !settled.transaction) {
        return unpaid(settled.errorMessage ?? settled.errorReason ?? "The payment didn't settle")
      }
      const wallet = settled.payer ?? verified.payer ?? null
      return {
        paid: {
          wallet: wallet ? wallet.toLowerCase() : null,
          reference: referenceFor(settled.transaction),
          transaction: settled.transaction,
          paidAt: new Date(),
        },
        headers: { "PAYMENT-RESPONSE": encodePaymentResponseHeader(settled) },
      }
    },
  }
}

export type X402Checkout = ReturnType<typeof x402Checkout>

// ------------------------------------------------------------------ Daimo

export type DaimoSession = {
  sessionId: string
  status: string
  clientSecret?: string
  metadata?: Record<string, string> | null
  destination?: {
    type?: string
    address?: string
    chainId?: number
    tokenAddress?: string
    amountUnits?: string
    delivery?: { txHash?: string; receivedUnits?: string }
  }
  paymentMethod?: { source?: { address?: string } } | null
}

// Daimo's checkout takes any wallet, chain, token or exchange balance and
// delivers USDC on Base to our payout address. Sessions are created and read
// with our secret key, server side only.
export function daimoClient(options: {
  apiKey: string
  fetch?: typeof fetch
  baseUrl?: string
}) {
  const fetcher = options.fetch ?? fetch
  const base = options.baseUrl ?? "https://api.daimo.com"
  async function call(path: string, init: RequestInit = {}) {
    const res = await fetcher(`${base}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
      },
      signal: AbortSignal.timeout(15_000),
    })
    const data = (await res.json().catch(() => ({}))) as { session?: DaimoSession; error?: unknown }
    if (!res.ok || !data.session) {
      throw new Error(`Daimo answered HTTP ${res.status}`)
    }
    return data.session
  }
  return {
    createSession(request: SeedingRequest) {
      return call("/v1/sessions", {
        method: "POST",
        body: JSON.stringify({
          destination: {
            type: "evm",
            address: request.payTo,
            chainId: 8453,
            tokenAddress: USDC_BASE,
            amountUnits: (request.priceUsd as number).toFixed(2),
          },
          display: { title: `Automated reviews for ${request.domain}`, verb: "Pay" },
          metadata: { seedingRequestId: request.id },
        }),
      })
    },
    session(sessionId: string) {
      return call(`/v1/sessions/${encodeURIComponent(sessionId)}`)
    },
  }
}

export type DaimoClient = ReturnType<typeof daimoClient>

// A finished Daimo session pays a request only when it's this request's
// session, it succeeded, and it delivered at least the price in USDC on Base
// to the request's payout address.
export function daimoPayment(
  session: DaimoSession,
  request: SeedingRequest,
  now = new Date()
): SeedingPayment | { problem: string } {
  const to = session.destination
  if (session.metadata?.seedingRequestId !== request.id) {
    return { problem: "That checkout belongs to another request" }
  }
  if (session.status !== "succeeded") {
    return { problem: `The checkout is ${session.status.replaceAll("_", " ")}` }
  }
  if (
    to?.type !== "evm" ||
    to.chainId !== 8453 ||
    to.address?.toLowerCase() !== request.payTo?.toLowerCase() ||
    to.tokenAddress?.toLowerCase() !== USDC_BASE.toLowerCase()
  ) {
    return { problem: "That checkout didn't pay our address in USDC on Base" }
  }
  const received = Number(to.delivery?.receivedUnits ?? 0)
  if (!to.delivery?.txHash || !(received + 1e-9 >= (request.priceUsd ?? Infinity))) {
    return { problem: "That checkout delivered less than the price" }
  }
  const payer = session.paymentMethod?.source?.address
  return {
    wallet: payer ? payer.toLowerCase() : null,
    reference: referenceFor(to.delivery.txHash),
    transaction: to.delivery.txHash,
    paidAt: now,
  }
}

// Daimo-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.body">.
export function daimoSignatureValid(
  header: string | undefined,
  rawBody: string,
  secret: string,
  now = new Date()
) {
  const parts = Object.fromEntries(
    (header ?? "").split(",").map((part) => part.trim().split("=", 2) as [string, string])
  )
  const t = Number(parts.t)
  if (!parts.v1 || !Number.isFinite(t)) return false
  if (Math.abs(now.getTime() / 1000 - t) > 300) return false
  const expected = createHmac("sha256", secret).update(`${parts.t}.${rawBody}`).digest()
  const given = Buffer.from(parts.v1, "hex")
  return given.length === expected.length && timingSafeEqual(given, expected)
}
