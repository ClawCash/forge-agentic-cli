"use client"

import { useRouter } from "next/navigation"
import { useState } from "react"
import { Button } from "@/components/arc/button/button"
import styles from "./views.module.css"

// Moves a merchant's seeding request: runs a free one, retries a failed run,
// marks an old free one seeded or declined, or reopens it.
export function SeedingActions({ id, status }: { id: string; status: string }) {
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState(false)

  async function set(next: string) {
    setBusy(next)
    setError(false)
    const res = await fetch("/admin/seeding", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, status: next }),
    }).catch(() => null)
    setBusy(null)
    if (!res?.ok) {
      setError(true)
      return
    }
    router.refresh()
  }

  const button = (next: string, label: string, variant?: "secondary" | "ghost") => (
    <Button size="sm" variant={variant} onClick={() => set(next)} loading={busy === next} disabled={!!busy}>
      {label}
    </Button>
  )
  return (
    <div className={styles.actions}>
      {status === "open" ? (
        <>
          {button("queued", "Run free")}
          {button("seeded", "Mark seeded", "secondary")}
          {button("declined", "Decline", "secondary")}
        </>
      ) : status === "failed" ? (
        button("queued", "Retry run")
      ) : status === "seeded" || status === "declined" ? (
        button("open", "Reopen", "ghost")
      ) : null}
      {error && (
        <span className={styles.error} role="alert">
          Couldn&apos;t update it. Try again.
        </span>
      )}
    </div>
  )
}
