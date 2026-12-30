import * as React from "react"
import { XIcon } from "lucide-react"
import { Dialog as DialogPrimitive } from "radix-ui"

import { fromToast } from "@/components/ui/dismiss"
import { Plate, type IconLike } from "@/components/ui/plate"
import { watchScrollEdges } from "@/components/ui/scroll-edges"
import { confirmAction } from "@/lib/confirm"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

/**
 * Radix lets a dialog leave with motion when `open` turns false. One that its parent simply
 * stops rendering is still open at that moment: its element is put back, without life,
 * until the closing animation has run.
 */
function leaveWithMotion(node: HTMLElement) {
  if (node.dataset.state !== "open") return
  queueMicrotask(() => {
    // Still there: Strict Mode runs effects twice
    if (node.isConnected) return
    node.inert = true
    node.style.pointerEvents = "none"
    node.dataset.state = "closed"
    // The overlay comes after its content here, and belongs below it
    if (node.dataset.slot?.endsWith("overlay")) document.body.lastElementChild!.before(node)
    else document.body.append(node)
    const { animationName } = getComputedStyle(node)
    if (!animationName || animationName === "none") return node.remove()
    node.addEventListener("animationend", (e) => {
      if (e.target === node) node.remove()
    })
    // An animation in a hidden window doesn't end
    setTimeout(() => node.remove(), 400)
  })
}

/** For the overlay and the content of a dialog or question. The parts of the content rise only once. */
export function useDialogMotion<T extends HTMLElement>(ref?: React.Ref<T>) {
  const shown = React.useRef<T>(null)
  React.useLayoutEffect(
    () => () => {
      if (shown.current) leaveWithMotion(shown.current)
    },
    []
  )
  return {
    ref: React.useCallback(
      (node: T | null) => {
        shown.current = node
        if (typeof ref === "function") ref(node)
        else if (ref) ref.current = node
      },
      [ref]
    ),
    onAnimationEnd: (e: React.AnimationEvent<HTMLElement>) => {
      if (e.target === e.currentTarget && e.animationName !== "ov-fade-in") {
        e.currentTarget.dataset.settled = ""
      }
    },
  }
}

function DialogOverlay({
  className,
  ref: outer,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  const { ref } = useDialogMotion(outer)
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      ref={ref}
      className={cn(
        "motion-overlay fixed inset-0 z-50 bg-[#0b1430]/35 backdrop-blur-[2px]",
        className
      )}
      {...props}
    />
  )
}

/** The round close button of every dialog and panel */
const closeButton =
  "press grid size-[30px] shrink-0 place-items-center rounded-full bg-track text-ink-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4"

function CloseButton({ className, label = "Close", ...props }: React.ComponentProps<"button"> & { label?: string }) {
  return (
    <button type="button" aria-label={label} className={cn(closeButton, className)} {...props}>
      <XIcon />
    </button>
  )
}

const SIZES = {
  sm: "max-w-[min(400px,calc(100%-32px))]",
  md: "max-w-[min(480px,calc(100%-32px))]",
  lg: "max-w-[min(580px,calc(100%-32px))]",
  xl: "max-w-[min(720px,calc(100%-32px))]",
  wide: "max-w-[min(960px,calc(100%-32px))]",
}

/**
 * With `size` it is a frame for `DialogHead`, `DialogBody`, and `DialogFoot`: only the body
 * scrolls. Without, it is one box with padding, which scrolls as a whole.
 */
function DialogContent({
  className,
  children,
  size,
  showCloseButton = true,
  stay = false,
  ref,
  onInteractOutside,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  size?: keyof typeof SIZES
  showCloseButton?: boolean
  /** A click outside does nothing. For dialogs with fields. */
  stay?: boolean
}) {
  const motion = useDialogMotion(ref)
  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        onInteractOutside={(e) => {
          if (stay || fromToast(e)) e.preventDefault()
          else onInteractOutside?.(e)
        }}
        className={cn(
          "motion-dialog fixed top-[50%] left-[50%] z-50 flex max-h-[calc(100dvh-2rem)] w-full translate-x-[-50%] translate-y-[-50%] flex-col elev-pop rounded-3xl bg-card outline-none",
          size
            ? ["overflow-hidden", SIZES[size]]
            : "max-w-[calc(100%-2rem)] gap-4 overflow-y-auto p-6 sm:max-w-lg",
          className
        )}
        {...props}
        {...motion}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            className={cn(closeButton, "absolute top-5 right-5 z-20")}
          >
            <XIcon />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

/* ---------- The frame: head and foot stay, the body scrolls ---------- */

function DialogHead({
  lead,
  title,
  description,
  className,
}: {
  /** An `<AppTile name="servers" className="size-10" />`, or an icon for a plate */
  lead?: IconLike
  title: React.ReactNode
  description?: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn("flex shrink-0 items-center gap-3.5 pt-5 pr-[66px] pb-3 pl-6", className)}>
      {lead && (React.isValidElement(lead) ? lead : <Plate icon={lead} size="md" />)}
      <div className="min-w-0">
        <DialogTitle className="[overflow-wrap:anywhere]">{title}</DialogTitle>
        {description && (
          <DialogDescription className="mt-0.5 text-[13px] leading-[18px]">{description}</DialogDescription>
        )}
      </div>
    </div>
  )
}

const EDGE =
  "pointer-events-none absolute inset-x-0 z-10 h-px bg-border opacity-0 transition-opacity"

function DialogBody({
  height,
  className,
  children,
}: {
  /** Fixed, for a dialog whose pages must not change its size. A low window makes it smaller. */
  height?: number
  className?: string
  children: React.ReactNode
}) {
  return (
    <div className="relative flex min-h-0 flex-col" style={{ height }}>
      <div ref={watchScrollEdges} className="peer relative min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className={cn("px-6 pt-2 pb-5", className)}>{children}</div>
      </div>
      <span aria-hidden className={cn(EDGE, "top-0 peer-data-[more-above]:opacity-100")} />
      <span aria-hidden className={cn(EDGE, "bottom-0 peer-data-[more-below]:opacity-100")} />
    </div>
  )
}

function DialogFoot({
  left,
  className,
  children,
}: {
  /** Quiet actions, such as "Test connection" */
  left?: React.ReactNode
  className?: string
  children: React.ReactNode
}) {
  return (
    <div className={cn("flex min-h-16 shrink-0 flex-wrap items-center justify-end gap-2 bg-well px-6 py-3.5", className)}>
      {left && <div className="-ml-2 mr-auto flex min-w-0 items-center gap-2">{left}</div>}
      {children}
    </div>
  )
}

/** Around head, body, and foot when Enter in a field sends them */
function DialogForm({ className, onSubmit, ...props }: React.ComponentProps<"form">) {
  return (
    <form
      noValidate
      className={cn("flex min-h-0 flex-col", className)}
      onSubmit={(e) => {
        e.preventDefault()
        // A dialog can be opened from inside another form
        e.stopPropagation()
        onSubmit?.(e)
      }}
      {...props}
    />
  )
}

/**
 * Asks before typed text is lost. Give `onOpenChange` to the Dialog, and `leave` to Cancel.
 */
export function useLeaveGuard({
  dirty,
  onClose,
  title = "Discard your changes?",
  description = "What you typed here isn't saved.",
  leaveLabel = "Discard",
}: {
  dirty: boolean
  onClose: () => void
  title?: string
  description?: string
  leaveLabel?: string
}) {
  const asking = React.useRef(false)
  const leave = async () => {
    if (asking.current) return
    if (dirty) {
      asking.current = true
      const confirmed = await confirmAction({
        title,
        description,
        confirmLabel: leaveLabel,
        cancelLabel: "Keep editing",
        destructive: true,
      })
      asking.current = false
      if (!confirmed) return
    }
    onClose()
  }
  return {
    leave: () => void leave(),
    onOpenChange: (open: boolean) => {
      if (!open) void leave()
    },
  }
}

/* ---------- Parts for the box with padding ---------- */

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-1 pr-9 text-left", className)}
      {...props}
    />
  )
}

/** On a well at the end, and always in sight */
function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "sticky -bottom-6 z-10 -mx-6 mt-2 -mb-6 flex shrink-0 flex-row flex-wrap items-center justify-end gap-2 rounded-b-3xl bg-well px-6 py-3.5",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">Close</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("font-display text-xl leading-tight font-bold", className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-[13px] leading-[18px] text-ink-2", className)}
      {...props}
    />
  )
}

export {
  CloseButton,
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFoot,
  DialogFooter,
  DialogForm,
  DialogHead,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
