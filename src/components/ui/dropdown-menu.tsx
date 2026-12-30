import * as React from "react"
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui"

import { Keys } from "@/components/ui/keys"
import { createMenu } from "@/components/ui/menu"
import { cn } from "@/lib/utils"

const parts = createMenu(DropdownMenuPrimitive, "dropdown-menu")

function DropdownMenu(props: React.ComponentProps<typeof DropdownMenuPrimitive.Root>) {
  return <DropdownMenuPrimitive.Root data-slot="dropdown-menu" {...props} />
}

function DropdownMenuTrigger(props: React.ComponentProps<typeof DropdownMenuPrimitive.Trigger>) {
  return <DropdownMenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />
}

/** "⌘R" as key caps */
function DropdownMenuShortcut({ className, children, ...props }: React.ComponentProps<"span">) {
  return (
    <span data-slot="dropdown-menu-shortcut" className={cn("ml-auto pl-3", className)} {...props}>
      {typeof children === "string" ? <Keys keys={children} /> : children}
    </span>
  )
}

const DropdownMenuPortal = DropdownMenuPrimitive.Portal
const DropdownMenuGroup = DropdownMenuPrimitive.Group
const DropdownMenuRadioGroup = DropdownMenuPrimitive.RadioGroup
const DropdownMenuContent = parts.Content
const DropdownMenuItem = parts.Item
const DropdownMenuCheckboxItem = parts.CheckboxItem
const DropdownMenuRadioItem = parts.RadioItem
const DropdownMenuLabel = parts.Label
const DropdownMenuSeparator = parts.Separator
const DropdownMenuTiles = parts.Tiles
const DropdownMenuTile = parts.Tile
const DropdownMenuSub = parts.Sub
const DropdownMenuSubTrigger = parts.SubTrigger
const DropdownMenuSubContent = parts.SubContent

export {
  DropdownMenu,
  DropdownMenuPortal,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTiles,
  DropdownMenuTile,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
}
