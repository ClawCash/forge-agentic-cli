"use client"

// A trash button on an API's row in the sidebar. It asks once, then takes the
// API off the owner's account. Its reviews and public page stay.

import * as Dialog from "@radix-ui/react-dialog"
import { Trash2 } from "lucide-react"
import { useRouter } from "next/navigation"
import { useEffect, useRef, useState } from "react"
import { act } from "@/app/merchants/act"
import { Button } from "@/components/arc/button/button"
import { Tooltip } from "@/components/arc/tooltip/tooltip"
import styles from "./remove-api.module.css"

export function RemoveApiButton({
  domain,
  verified,
  current,
}: {
  domain: string
  verified: boolean
  current: boolean
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Opens inside the app frame, so it keeps the app's fonts and tokens.
  const trigger = useRef<HTMLButtonElement>(null)
  const [frame, setFrame] = useState<HTMLElement | null>(null)
  useEffect(() => setFrame(trigger.current?.closest("section") ?? null), [])

  async function remove() {
    setBusy(true)
    setError(null)
    const { ok, data } = await act("remove", domain, {})
    setBusy(false)
    if (!ok) {
      setError(String(data.error ?? "Couldn't remove it. Try again."))
      return
    }
    setOpen(false)
    if (current) router.replace(window.location.pathname)
    router.refresh()
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (busy) return
        setOpen(next)
        setError(null)
      }}
    >
      <Tooltip content="Remove" side="right">
        <Dialog.Trigger asChild>
          <button ref={trigger} type="button" className={styles.trigger} aria-label={`Remove ${domain}`}>
            <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </Dialog.Trigger>
      </Tooltip>
      <Dialog.Portal container={frame}>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content className={styles.dialog}>
          <Dialog.Title className={styles.title}>Remove {domain}?</Dialog.Title>
          <Dialog.Description className={styles.description}>
            {verified
              ? "It comes off your account with its Verified badge, profile, seeding and weekly emails. Its reviews and public page stay, and you can claim it again any time."
              : "Its claim comes off your account. You can claim it again any time."}
          </Dialog.Description>
          {error && (
            <p className={styles.error} role="alert">
              {error}
            </p>
          )}
          <div className={styles.actions}>
            <Dialog.Close asChild>
              <Button variant="ghost" size="sm" disabled={busy}>
                Cancel
              </Button>
            </Dialog.Close>
            <Button variant="danger" size="sm" loading={busy} onClick={remove}>
              Remove
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
