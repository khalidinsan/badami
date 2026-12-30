import * as React from "react"
import { Tooltip as TooltipPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { splitKeys } from "@/components/ui/keys"

/** One for the whole window: the first tooltip waits, the next one opens at once. */
function TooltipProvider({
  delayDuration = 400,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      {...props}
    />
  )
}

function Tooltip({
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />
}

function TooltipTrigger({
  onFocus,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return (
    <TooltipPrimitive.Trigger
      data-slot="tooltip-trigger"
      onFocus={(e) => {
        onFocus?.(e)
        // A menu gives the focus back after a click: that is no reason to open
        if (!e.currentTarget.matches(":focus-visible")) e.preventDefault()
      }}
      {...props}
    />
  )
}

function TooltipContent({
  className,
  sideOffset = 6,
  keys,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content> & {
  /** The shortcut that does the same: "⌘R" */
  keys?: string | string[]
}) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        collisionPadding={8}
        className={cn(
          "motion-tooltip z-50 flex w-fit max-w-72 items-center gap-2 rounded-[10px] bg-[#17244c] px-2.5 py-1.5 text-xs leading-4 font-medium text-balance text-on-night shadow-[0_8px_24px_#0b143040] dark:shadow-[inset_0_0_0_1px_#ffffff26,0_8px_24px_#00000080]",
          className
        )}
        {...props}
      >
        {children}
        {keys && (
          <span className="flex shrink-0 gap-0.5">
            {(typeof keys === "string" ? splitKeys(keys) : keys).map((key) => (
              <kbd key={key} className="grid h-[18px] min-w-[18px] place-items-center rounded-[5px] bg-white/15 px-1 font-sans text-[11px] leading-none">
                {key}
              </kbd>
            ))}
          </span>
        )}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

/** A tooltip in one line, in place of `title`. An icon button still needs its `aria-label`. */
function Tip({
  label,
  keys,
  side,
  children,
}: {
  label: React.ReactNode
  keys?: string | string[]
  side?: "top" | "right" | "bottom" | "left"
  children: React.ReactElement
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={side} keys={keys}>{label}</TooltipContent>
    </Tooltip>
  )
}

export { Tip, Tooltip, TooltipTrigger, TooltipContent, TooltipProvider }
