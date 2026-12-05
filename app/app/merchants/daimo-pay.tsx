"use client"

import "@daimo/sdk/web/theme.css"
import { DaimoModal, DaimoSDKProvider } from "@daimo/sdk/web"

// Daimo's checkout modal, loaded only when someone opens it.
export default function DaimoPay({
  sessionId,
  clientSecret,
  onDone,
  onClose,
}: {
  sessionId: string
  clientSecret: string
  onDone: () => void
  onClose: () => void
}) {
  return (
    <DaimoSDKProvider>
      <DaimoModal sessionId={sessionId} clientSecret={clientSecret} onPaymentCompleted={onDone} onClose={onClose} />
    </DaimoSDKProvider>
  )
}
