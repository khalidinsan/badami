import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { AnimatePresence, motion } from "framer-motion"
import { Bell, Check, Info, TriangleAlert, X } from "lucide-react"
import { toast, useSonner, type Action, type ToastT } from "sonner"

import { Button } from "@/components/ui/button"
import { CopyButton } from "@/components/ui/copy-button"
import { EASE_LEAVE, EASE_OUT } from "@/components/ui/motion"
import { Plate, type IconLike, type Tone } from "@/components/ui/plate"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

const PLAIN_MS = 4_000
/** With an action, a warning, or an error */
const LONG_MS = 10_000
const GAP = 10
/** How much of the ones behind shows below the first */
const PEEK = 8

const PLATES: Record<string, { icon: IconLike; tone: Tone }> = {
  success: { icon: Check, tone: "success" },
  error: { icon: X, tone: "danger" },
  warning: { icon: TriangleAlert, tone: "warning" },
  info: { icon: Info, tone: "blue" },
  loading: { icon: Spinner, tone: "blue" },
  default: { icon: Bell, tone: "blue" },
}

/** `toast.*` of sonner in the look of Badami. Mount once per window. */
export function Toaster({
  position = "right",
  bottom = 24,
  right = 24,
}: {
  position?: "right" | "center"
  bottom?: number
  /** Distance to the right edge. In a narrow window it gets smaller, so the toast still fits. */
  right?: number
}) {
  const { toasts } = useSonner()
  const [open, setOpen] = useState(false)
  const [heights, setHeights] = useState<Record<string, number>>({})
  const root = useRef<HTMLElement>(null)

  // Alt+T goes to the toasts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.code === "KeyT") root.current?.querySelector<HTMLElement>("button")?.focus()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [])

  // The newest is first, and lies in front
  const shown = toasts.slice(0, window.innerWidth < 800 ? 2 : 3)
  if (open && shown.length === 0) setOpen(false)
  const heightOf = (t: ToastT) => heights[t.id] ?? 60
  const openHeight = shown.reduce((sum, t) => sum + heightOf(t) + GAP, 0)

  let above = 0
  return createPortal(
    <section
      ref={root}
      data-slot="toaster"
      aria-label="Notifications"
      aria-live="polite"
      aria-relevant="additions text"
      className={cn("pointer-events-none fixed z-[1000]", position === "center" && "left-1/2 -translate-x-1/2")}
      style={{
        bottom,
        width: "min(360px, 100vw - 32px)",
        ...(position === "right" && { right: `clamp(16px, ${right}px, 100vw - min(360px, 100vw - 32px) - 16px)` }),
      }}
      onPointerLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false)
      }}
    >
      {/* Keeps the stack open between two toasts */}
      {open && <div className="pointer-events-auto absolute inset-x-0 bottom-0" style={{ height: openHeight }} />}
      <ol>
        <AnimatePresence>
          {shown.map((t, i) => {
            const y = open ? -above : -(shown.length - 1 - i) * PEEK
            above += heightOf(t) + GAP
            return (
              <motion.li
                key={t.id}
                initial={{ opacity: 0, y: y + 24, scale: 0.92 }}
                animate={{ opacity: 1, y, scale: open ? 1 : 1 - i * 0.05 }}
                exit={{ opacity: 0, x: position === "right" ? 48 : 0, transition: { duration: 0.2, ease: EASE_LEAVE } }}
                transition={{ duration: 0.42, ease: EASE_OUT, opacity: { duration: 0.14 } }}
                drag="x"
                dragSnapToOrigin
                dragElastic={0.6}
                dragConstraints={{ left: 0, right: 0 }}
                onDragEnd={(_, info) => {
                  if (Math.abs(info.offset.x) > 80) close(t)
                }}
                onPointerEnter={() => setOpen(true)}
                // The ones behind are not higher than the first
                style={{ zIndex: shown.length - i, height: open || i === 0 ? undefined : heightOf(shown[0]) }}
                className="pointer-events-auto absolute inset-x-0 bottom-0 origin-bottom overflow-hidden rounded-[20px] elev-pop bg-popover text-popover-foreground dark:bg-[#18243f]"
              >
                <ToastCard
                  toast={t}
                  paused={open}
                  behind={!open && i > 0}
                  onHeight={(height) => setHeights((h) => (h[t.id] === height ? h : { ...h, [t.id]: height }))}
                />
              </motion.li>
            )
          })}
        </AnimatePresence>
      </ol>
    </section>,
    document.body,
  )
}

function close(t: ToastT) {
  toast.dismiss(t.id)
  t.onDismiss?.(t)
}

const isAction = (action: ToastT["action"]): action is Action =>
  typeof action === "object" && action !== null && "label" in action

const read = (text: ToastT["title"]) => (typeof text === "function" ? text() : text)

function ToastCard({
  toast: t,
  paused,
  behind,
  onHeight,
}: {
  toast: ToastT
  paused: boolean
  behind: boolean
  onHeight: (height: number) => void
}) {
  const type = t.type ?? "default"
  const [details, setDetails] = useState(false)
  const [isCut, setIsCut] = useState(false)
  const text = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const description = read(t.description)

  // The clock stops while the pointer or the focus is here
  const rule = t.action || t.cancel || type === "warning" || type === "error" ? LONG_MS : PLAIN_MS
  const ms = type === "loading" ? Infinity : Math.max(rule, t.duration ?? 0)
  const left = useRef(ms)
  useEffect(() => {
    left.current = ms
  }, [t, ms])
  useEffect(() => {
    if (paused || details || left.current === Infinity) return
    const start = Date.now()
    const timer = setTimeout(() => {
      toast.dismiss(t.id)
      t.onAutoClose?.(t)
    }, left.current)
    return () => {
      clearTimeout(timer)
      left.current -= Date.now() - start
    }
  }, [t, ms, paused, details])

  useLayoutEffect(() => {
    const node = text.current
    if (node && !details) setIsCut(node.scrollHeight > node.clientHeight + 1)
  }, [description, details])

  useLayoutEffect(() => {
    onHeight(card.current!.offsetHeight)
  })

  const button = (action: ToastT["action"], variant: "secondary" | "neutral") =>
    isAction(action) ? (
      <Button
        size="sm"
        variant={variant}
        className="h-[30px]"
        onClick={(e) => {
          action.onClick(e)
          if (!e.defaultPrevented) toast.dismiss(t.id)
        }}
      >
        {action.label}
      </Button>
    ) : (
      (action as ReactNode)
    )

  // Two buttons go below the text, so that it keeps its width
  const below = isCut || details || (t.action && t.cancel)
  const { icon, tone } = PLATES[type] ?? PLATES.default
  return (
    <div
      ref={card}
      inert={behind}
      className={cn("flex min-h-[60px] items-center gap-3 py-3 pr-3 pl-3.5 transition-opacity duration-200", below && "items-start", behind && "opacity-0")}
    >
      <Plate icon={t.icon ? <>{t.icon}</> : icon} tone={tone} className="motion-mark" />
      <div className="min-w-0 flex-1">
        <div className="line-clamp-2 text-[13px] leading-[18px] font-semibold [overflow-wrap:anywhere]">{read(t.title)}</div>
        {description && !details && (
          <div ref={text} className="line-clamp-2 text-xs leading-4 text-ink-2 [overflow-wrap:anywhere]">{description}</div>
        )}
        {details && (
          <div className="mt-2 rounded-xl bg-well p-2.5">
            <div ref={text} className="max-h-28 overflow-y-auto font-mono text-xs leading-4 whitespace-pre-wrap text-ink-2 select-text [overflow-wrap:anywhere]">
              {description}
            </div>
            <CopyButton label="Copy details" variant="outline" className="mt-2" text={() => text.current?.textContent ?? String(description)}>
              Copy
            </CopyButton>
          </div>
        )}
        {below && (
          <div className="mt-2 flex flex-wrap gap-2">
            {t.action && button(t.action, "secondary")}
            {t.cancel && button(t.cancel, "neutral")}
            {(isCut || details) && (
              <Button size="sm" variant="neutral" className="h-[30px]" onClick={() => setDetails(!details)}>
                {details ? "Hide details" : "Details"}
              </Button>
            )}
          </div>
        )}
      </div>
      {!below && t.action && button(t.action, "secondary")}
      <button
        type="button"
        aria-label="Close"
        onClick={() => close(t)}
        className="grid size-7 shrink-0 place-items-center rounded-full text-ink-2 outline-none hover:bg-track hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <X className="size-4" />
      </button>
    </div>
  )
}
