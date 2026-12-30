import * as React from "react"
import { ContextMenu as ContextMenuPrimitive, type DropdownMenu as DropdownMenuPrimitive } from "radix-ui"

import { createMenu } from "@/components/ui/menu"

// The same Radix menu inside, only without `side` and `align`
const parts = createMenu(ContextMenuPrimitive as unknown as typeof DropdownMenuPrimitive, "context-menu")

function ContextMenu(props: React.ComponentProps<typeof ContextMenuPrimitive.Root>) {
  return <ContextMenuPrimitive.Root data-slot="context-menu" {...props} />
}

function ContextMenuTrigger(props: React.ComponentProps<typeof ContextMenuPrimitive.Trigger>) {
  return <ContextMenuPrimitive.Trigger data-slot="context-menu-trigger" {...props} />
}

const ContextMenuGroup = ContextMenuPrimitive.Group
const ContextMenuRadioGroup = ContextMenuPrimitive.RadioGroup
const ContextMenuContent = parts.Content
const ContextMenuItem = parts.Item
const ContextMenuCheckboxItem = parts.CheckboxItem
const ContextMenuRadioItem = parts.RadioItem
const ContextMenuLabel = parts.Label
const ContextMenuSeparator = parts.Separator
const ContextMenuTiles = parts.Tiles
const ContextMenuTile = parts.Tile
const ContextMenuSub = parts.Sub
const ContextMenuSubTrigger = parts.SubTrigger
const ContextMenuSubContent = parts.SubContent

export {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuCheckboxItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuLabel,
  ContextMenuTiles,
  ContextMenuTile,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent,
}
