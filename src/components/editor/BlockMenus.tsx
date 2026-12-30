import { createContext, useContext, useState, type ComponentProps as Props, type ReactNode } from "react";
import { blockHasType } from "@blocknote/core";
import { SideMenuExtension, TableHandlesExtension } from "@blocknote/core/extensions";
import {
  AddBlockButton,
  DragHandleButton,
  SideMenu,
  TableHandle,
  useBlockNoteEditor,
  useExtension,
  useExtensionState,
  type ComponentProps,
  type Components,
  type TableHandleProps,
} from "@blocknote/react";
import {
  BetweenHorizontalEnd,
  BetweenHorizontalStart,
  BetweenVerticalEnd,
  BetweenVerticalStart,
  Palette,
  Trash2,
} from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { MenuAction, MenuDef } from "@/components/ui/menu";
import { cn } from "@/lib/utils";
import { ColorGrid } from "./ColorGrid";

/* ---------- BlockNote's menu slots, filled with ours ---------- */

type MenuSlots = ComponentProps["Generic"]["Menu"];
const MenuOpen = createContext<{ setOpen: (open: boolean) => void }>({ setOpen: () => {} });

/**
 * Opens on a click, not on the press: the handles that open these menus are dragged too. The
 * trigger of our menu only marks the place.
 */
function MenuRoot({ onOpenChange, children }: MenuSlots["Root"]) {
  const [open, setOpen] = useState(false);
  const change = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };
  return (
    <MenuOpen value={{ setOpen: change }}>
      <DropdownMenu open={open} onOpenChange={change}>
        {children}
      </DropdownMenu>
    </MenuOpen>
  );
}

function MenuTrigger({ children }: MenuSlots["Trigger"]) {
  const { setOpen } = useContext(MenuOpen);
  return (
    <span className="relative inline-flex" onClick={() => setOpen(true)}>
      {children}
      <DropdownMenuTrigger asChild>
        <span aria-hidden tabIndex={-1} className="pointer-events-none absolute inset-0" />
      </DropdownMenuTrigger>
    </span>
  );
}

const handleClass =
  "grid place-items-center rounded-lg text-ink-2 outline-none hover:bg-track hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";

function SideButton({ icon, label, className: _, children, ...props }: ComponentProps["SideMenu"]["Button"]) {
  return (
    <button
      type="button"
      aria-label={label}
      {...props}
      className={cn(handleClass, "size-6 cursor-grab [&_svg]:size-5")}
    >
      {icon ?? children}
    </button>
  );
}

function HandleButton({ label, className, children, ...props }: ComponentProps["TableHandle"]["Root"]) {
  return (
    <button
      type="button"
      aria-label={label ?? "Row or column actions"}
      {...props}
      className={cn(className, "rounded-md!")}
    >
      {children ?? label}
    </button>
  );
}

/** The parts of the editor's own look that are ours */
export const withOurMenus = (base: Components): Components => ({
  ...base,
  SideMenu: { ...base.SideMenu, Button: SideButton },
  TableHandle: { ...base.TableHandle, Root: HandleButton },
  Generic: {
    ...base.Generic,
    Menu: { ...base.Generic.Menu, Root: MenuRoot, Trigger: MenuTrigger },
  },
});

/** Afterwards the cursor goes back into the text */
function Content({ menu, ...props }: Omit<Props<typeof DropdownMenuContent>, "menu"> & { menu: () => MenuDef }) {
  const editor = useBlockNoteEditor<any, any, any>();
  return (
    <DropdownMenuContent
      align="start"
      className="w-52"
      menu={menu}
      onCloseAutoFocus={(e) => {
        e.preventDefault();
        editor.focus();
      }}
      {...props}
    />
  );
}

/* ---------- Dots beside a block ---------- */

const colorItem = (panel: ReactNode): MenuAction => ({ label: "Color", icon: Palette, panel });

function BlockMenu() {
  const editor = useBlockNoteEditor<any, any, any>();
  const block = useExtensionState(SideMenuExtension, { editor, selector: (state) => state?.block });
  if (!block) return null;

  const has = (prop: "textColor" | "backgroundColor") => blockHasType(block, editor, block.type, { [prop]: "string" });
  const choice = (prop: "textColor" | "backgroundColor") =>
    has(prop)
      ? {
          value: (block.props[prop] as string) || "default",
          onChange: (color: string) => void editor.updateBlock(block, { props: { [prop]: color } }),
        }
      : undefined;
  const text = choice("textColor");
  const background = choice("backgroundColor");

  return (
    <Content
      side="left"
      menu={() => ({
        groups: [
          {
            items: [(text || background) && colorItem(<ColorGrid text={text} background={background} />)],
          },
        ],
        danger: [{ label: "Delete block", icon: Trash2, onSelect: () => editor.removeBlocks([block]) }],
      })}
    />
  );
}

/** Plus and dots beside the block that is pointed at */
export function BlockSideMenu() {
  return (
    <SideMenu>
      <AddBlockButton />
      <DragHandleButton dragHandleMenu={BlockMenu} />
    </SideMenu>
  );
}

/* ---------- Handles of a table ---------- */

function LineMenu({ orientation }: { orientation: "row" | "column" }) {
  const handles = useExtension(TableHandlesExtension);
  const state = useExtensionState(TableHandlesExtension);
  const isRow = orientation === "row";
  const block = state?.block as any;
  const index = isRow ? state?.rowIndex : state?.colIndex;
  if (block === undefined || index === undefined) return null;

  const add = (label: string, icon: MenuAction["icon"], side: "above" | "below" | "left" | "right"): MenuAction => ({
    label,
    icon,
    onSelect: () =>
      handles.addRowOrColumn(index, { orientation, side } as Parameters<typeof handles.addRowOrColumn>[1]),
  });
  return (
    <Content
      side={isRow ? "right" : "bottom"}
      menu={() => ({
        groups: [
          {
            items: [
              ...(isRow
                ? [
                    add("Add row above", BetweenHorizontalEnd, "above"),
                    add("Add row below", BetweenHorizontalStart, "below"),
                  ]
                : [
                    add("Add column left", BetweenVerticalEnd, "left"),
                    add("Add column right", BetweenVerticalStart, "right"),
                  ]),
            ],
          },
        ],
        danger: [
          {
            label: isRow ? "Delete row" : "Delete column",
            icon: Trash2,
            onSelect: () => handles.removeRowOrColumn(index, orientation),
          },
        ],
      })}
    />
  );
}
const RowMenu = () => <LineMenu orientation="row" />;
const ColumnMenu = () => <LineMenu orientation="column" />;

export const TableLineHandle = (props: TableHandleProps) => (
  <TableHandle {...props} tableHandleMenu={props.orientation === "row" ? RowMenu : ColumnMenu} />
);
