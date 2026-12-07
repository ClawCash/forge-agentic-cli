"use client"

import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { Button } from "@/components/arc/button/button"
import { motionTokens } from "@/components/arc/lib/motion-tokens"
import styles from "./tour.module.css"

// A short first-visit tour: a box beside each part of the page, with Next
// and Skip. Steps whose part isn't on the page are left out.

export type TourStep = { target: string; title: string; body: string }

const GAP = 14
const EDGE = 16
const BOX_W = 340
const PAD = 6

type Rect = { top: number; left: number; width: number; height: number }
type Place = { top: number; left: number; side: "right" | "left" | "below" | "above" | "sheet"; arrow: number }

// Where the box goes: beside the part when there's room, else below or
// above it, and as a sheet along the bottom on narrow screens.
function place(rect: Rect, box: { width: number; height: number }): Place {
  const vw = window.innerWidth
  const vh = window.innerHeight
  if (vw < 640) return { top: vh - box.height - EDGE, left: EDGE, side: "sheet", arrow: 0 }
  const top = Math.min(Math.max(rect.top, EDGE), vh - box.height - EDGE)
  const arrowY = (y: number) => Math.min(Math.max(y - top, 20), box.height - 20)
  const anchorY = Math.max(rect.top, EDGE) + Math.min(rect.height, vh) / 2
  if (rect.left + rect.width + GAP + box.width <= vw - EDGE) {
    return { top, left: rect.left + rect.width + GAP, side: "right", arrow: arrowY(Math.min(anchorY, rect.top + 40)) }
  }
  if (rect.left - GAP - box.width >= EDGE) {
    return { top, left: rect.left - GAP - box.width, side: "left", arrow: arrowY(Math.min(anchorY, rect.top + 40)) }
  }
  const left = Math.min(Math.max(rect.left + rect.width / 2 - box.width / 2, EDGE), vw - box.width - EDGE)
  const arrowX = Math.min(Math.max(rect.left + rect.width / 2 - left, 20), box.width - 20)
  const fit = (y: number) => Math.min(Math.max(y, EDGE), vh - box.height - EDGE)
  if (rect.top + rect.height + GAP + box.height <= vh - EDGE) {
    return { top: fit(rect.top + rect.height + GAP), left, side: "below", arrow: arrowX }
  }
  return { top: fit(rect.top - GAP - box.height), left, side: "above", arrow: arrowX }
}

export function Tour({ steps, onDone }: { steps: TourStep[]; onDone: () => void }) {
  const reduce = !!useReducedMotion()
  const [shown, setShown] = useState<TourStep[] | null>(null)
  const [index, setIndex] = useState(0)
  const [rect, setRect] = useState<Rect | null>(null)
  const [spot, setSpot] = useState<Place | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const next = useRef<HTMLButtonElement>(null)

  // Only the steps whose part is on the page, read once it has rendered.
  useEffect(() => {
    setShown(steps.filter((step) => document.querySelector(step.target)))
  }, [steps])

  const step = shown?.[index] ?? null
  const measure = useCallback(() => {
    const el = step ? document.querySelector(step.target) : null
    if (!el || !box.current) return
    const r = el.getBoundingClientRect()
    const next = { top: r.top, left: r.left, width: r.width, height: r.height }
    setRect(next)
    setSpot(place(next, { width: box.current.offsetWidth, height: box.current.offsetHeight }))
  }, [step])

  // Brings each part into view, then follows it as the page scrolls. The
  // dashboard scrolls a panel, not the window, so the part scrolls itself.
  useLayoutEffect(() => {
    const el = step ? document.querySelector(step.target) : null
    if (!el) return
    const r = el.getBoundingClientRect()
    if (r.top < EDGE || r.bottom > window.innerHeight - EDGE) {
      el.scrollIntoView({
        block: r.height < window.innerHeight * 0.6 ? "center" : "start",
        behavior: reduce ? "auto" : "smooth",
      })
    }
    measure()
    const settle = window.setTimeout(measure, reduce ? 0 : 420)
    window.addEventListener("resize", measure)
    window.addEventListener("scroll", measure, true)
    return () => {
      window.clearTimeout(settle)
      window.removeEventListener("resize", measure)
      window.removeEventListener("scroll", measure, true)
    }
  }, [step, measure, reduce])

  useEffect(() => {
    next.current?.focus({ preventScroll: true })
  }, [index, shown])

  useEffect(() => {
    if (shown && shown.length === 0) onDone()
  }, [shown, onDone])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onDone()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [onDone])

  if (!shown || !step) return null
  const last = index === shown.length - 1
  // The lit area stays inside the window, even around a tall part.
  const lit = rect && {
    top: Math.max(rect.top, 8) - PAD,
    left: rect.left - PAD,
    width: rect.width + PAD * 2,
    height: Math.min(rect.top + rect.height, window.innerHeight - 8) - Math.max(rect.top, 8) + PAD * 2,
  }

  return createPortal(
    <div className={styles.layer}>
      {lit && <div className={styles.spot} aria-hidden="true" style={lit} />}
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-describedby="tour-body"
        className={styles.box}
        data-side={spot?.side}
        style={{
          width: BOX_W,
          top: spot?.top ?? 0,
          left: spot?.left ?? 0,
          visibility: spot ? "visible" : "hidden",
        }}
      >
        {spot && spot.side !== "sheet" && (
          <span
            className={styles.arrow}
            data-side={spot.side}
            style={spot.side === "left" || spot.side === "right" ? { top: spot.arrow } : { left: spot.arrow }}
          />
        )}
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={index}
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: { duration: reduce ? 0 : motionTokens.duration.fast } }}
            transition={reduce ? { duration: 0 } : { duration: motionTokens.duration.standard }}
          >
            <p className={styles.count}>
              {index + 1} of {shown.length}
            </p>
            <h2 id="tour-title" className={styles.title}>
              {step.title}
            </h2>
            <p id="tour-body" className={styles.body}>
              {step.body}
            </p>
          </motion.div>
        </AnimatePresence>
        <div className={styles.actions}>
          <Button variant="ghost" size="sm" onClick={onDone}>
            Skip
          </Button>
          <Button
            ref={next}
            size="sm"
            onClick={() => (last ? onDone() : setIndex(index + 1))}
          >
            {last ? "Done" : "Next"}
          </Button>
        </div>
      </div>
    </div>,
    document.body
  )
}
