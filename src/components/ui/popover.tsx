import * as React from "react"
import { Popover as PopoverPrimitive } from "radix-ui"

import { fromToast } from "@/components/ui/dismiss"
import {
  placeHighlight,
  popupLabel,
  popupRow,
  popupSeparator,
  popupSurface,
  RowContent,
  RowRegion,
  type RowParts,
} from "@/components/ui/menu"
import { cn } from "@/lib/utils"

function Popover({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />
}

function PopoverTrigger({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}

function PopoverContent({
  className,
  align = "center",
  sideOffset = 6,
  console,
  onInteractOutside,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content> & {
  /** Over a terminal, a log, or an editor */
  console?: boolean
}) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        collisionPadding={8}
        onInteractOutside={(e) => {
          if (fromToast(e)) e.preventDefault()
          else onInteractOutside?.(e)
        }}
        className={cn(
          popupSurface(console),
          "motion-popup max-h-(--radix-popper-available-height) w-72 max-w-[calc(100vw-16px)] overflow-y-auto p-4",
          className
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  )
}

function PopoverAnchor({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />
}

function PopoverHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="popover-header"
      className={cn("flex flex-col gap-1 text-sm", className)}
      {...props}
    />
  )
}

function PopoverTitle({ className, ...props }: React.ComponentProps<"h2">) {
  return (
    <div
      data-slot="popover-title"
      className={cn("font-medium", className)}
      {...props}
    />
  )
}

function PopoverDescription({
  className,
  ...props
}: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="popover-description"
      className={cn("text-muted-foreground", className)}
      {...props}
    />
  )
}

/** Rows as in a menu, for choices that apply at once. Use it in `<PopoverContent className="p-1.5">`. */
function PopoverRows({ className, children, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      onPointerMove={(e) => placeHighlight(e.currentTarget, e.target)}
      onPointerLeave={(e) => placeHighlight(e.currentTarget, null)}
      onFocus={(e) => placeHighlight(e.currentTarget, e.target)}
      onBlur={(e) => placeHighlight(e.currentTarget, e.relatedTarget)}
      onKeyDown={(e) => {
        const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
        if (!step || !(e.target instanceof HTMLButtonElement)) return
        e.preventDefault()
        const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-row]:not(:disabled)")]
        rows[(rows.indexOf(e.target) + step + rows.length) % rows.length]?.focus()
      }}
      {...props}
    >
      <RowRegion className={className}>{children}</RowRegion>
    </div>
  )
}

function PopoverRow({
  icon,
  sub,
  value,
  keys,
  checked,
  mark,
  running,
  reason,
  disabled,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<"button">, "value"> & RowParts) {
  const parts = { icon, sub, value, keys, checked, mark, running, reason }
  const isOff = disabled || running || reason !== undefined
  return (
    <button
      type="button"
      {...(mark === "switch" ? { role: "switch", "aria-checked": checked } : { "aria-pressed": checked })}
      // A disabled row is not lit
      {...(!isOff && { "data-row": "" })}
      data-disabled={isOff || undefined}
      disabled={isOff}
      className={cn(popupRow, "active:scale-100", className)}
      {...props}
    >
      <RowContent {...parts}>{children}</RowContent>
    </button>
  )
}

function PopoverLabel({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn(popupLabel, className)} {...props} />
}

function PopoverSeparator({ className }: { className?: string }) {
  return <div role="separator" className={cn(popupSeparator, className)} />
}

export {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverAnchor,
  PopoverHeader,
  PopoverTitle,
  PopoverDescription,
  PopoverRows,
  PopoverRow,
  PopoverLabel,
  PopoverSeparator,
}
