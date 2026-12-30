import * as React from "react"
import { CheckIcon, ChevronDownIcon } from "lucide-react"
import { Select as SelectPrimitive } from "radix-ui"

import {
  placeHighlight,
  popupLabel,
  popupRow,
  popupSeparator,
  popupSurface,
  RowRegion,
} from "@/components/ui/menu"
import { renderIcon, type IconLike } from "@/components/ui/plate"
import { watchScrollEdges } from "@/components/ui/scroll-edges"
import { cn } from "@/lib/utils"

function Select({
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Root>) {
  return <SelectPrimitive.Root data-slot="select" {...props} />
}

function SelectGroup({
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Group>) {
  return <SelectPrimitive.Group data-slot="select-group" {...props} />
}

function SelectValue({
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Value>) {
  return <SelectPrimitive.Value data-slot="select-value" {...props} />
}

function SelectTrigger({
  className,
  size = "default",
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Trigger> & {
  size?: "sm" | "default"
}) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      data-size={size}
      className={cn(
        "group/select flex w-fit items-center justify-between gap-2 rounded-xl border border-input bg-card px-3 py-2 text-sm whitespace-nowrap transition-[color,border-color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring active:scale-100 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive data-[placeholder]:text-muted-foreground data-[size=default]:h-9 data-[size=sm]:h-8 data-[state=open]:border-ring data-[state=open]:ring-1 data-[state=open]:ring-ring *:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:flex *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-2 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground",
        className
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon asChild>
        <ChevronDownIcon className="size-4 text-ink-2 transition-transform duration-200 ease-out-quint group-data-[state=open]/select:rotate-180" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  )
}

/** Opens below its field, at least as wide as it. */
function SelectContent({
  className,
  children,
  align = "start",
  sideOffset = 4,
  console,
  ...props
}: Omit<React.ComponentProps<typeof SelectPrimitive.Content>, "position"> & {
  /** Over a terminal, a log, or an editor */
  console?: boolean
}) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        data-slot="select-content"
        position="popper"
        align={align}
        sideOffset={sideOffset}
        collisionPadding={8}
        onFocus={(e) => placeHighlight(e.currentTarget, e.target)}
        className={cn(
          popupSurface(console),
          "motion-popup max-h-[min(22rem,var(--radix-popper-available-height))] max-w-[calc(100vw-16px)] min-w-[max(8rem,var(--radix-popper-anchor-width))] overflow-hidden p-1.5",
          className
        )}
        {...props}
      >
        <SelectPrimitive.Viewport ref={watchScrollEdges} className="scroll-fade">
          <RowRegion>{children}</RowRegion>
        </SelectPrimitive.Viewport>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  )
}

function SelectLabel({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Label>) {
  return (
    <SelectPrimitive.Label
      data-slot="select-label"
      className={cn(popupLabel, className)}
      {...props}
    />
  )
}

/** `children` is also what the closed field shows. `icon`, `sub`, and `aside` are only in the list. */
function SelectItem({
  className,
  children,
  icon,
  sub,
  aside,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Item> & {
  icon?: IconLike
  sub?: React.ReactNode
  aside?: React.ReactNode
}) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      data-row=""
      className={cn(
        popupRow,
        "[&_[data-item-text]]:flex [&_[data-item-text]]:items-center [&_[data-item-text]]:gap-2 [&_svg:not([class*='text-'])]:text-ink-2",
        className
      )}
      {...props}
    >
      {icon && renderIcon(icon)}
      <span className="min-w-0 flex-1">
        <SelectPrimitive.ItemText data-item-text="">{children}</SelectPrimitive.ItemText>
        {sub && <span className="block text-xs leading-4 font-normal text-muted-foreground">{sub}</span>}
      </span>
      {aside && <span className="pl-3 text-xs font-normal text-muted-foreground">{aside}</span>}
      <span data-slot="select-item-indicator" className="grid size-4 shrink-0 place-items-center">
        <SelectPrimitive.ItemIndicator>
          <CheckIcon className="size-4 text-blue-ink" />
        </SelectPrimitive.ItemIndicator>
      </span>
    </SelectPrimitive.Item>
  )
}

function SelectSeparator({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Separator>) {
  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      className={cn(popupSeparator, className)}
      {...props}
    />
  )
}

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
}
