import * as React from "react";
import { createPortal } from "react-dom";
import type { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";
import { Check, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { Keys } from "@/components/ui/keys";
import { Plate, renderIcon, type IconLike } from "@/components/ui/plate";
import { watchScrollEdges } from "@/components/ui/scroll-edges";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

/* ---------- What menus, selects, and popovers share ---------- */

/** `console`: dark and solid in both themes, for what opens over a terminal, a log, or an editor. */
export const popupSurface = (console?: boolean) =>
  cn(
    "z-50 rounded-[18px] text-popover-foreground outline-none",
    console ? "dark elev-pop bg-[#18243f]" : "glass",
  );

export const popupRow = cn(
  "relative z-[1] flex min-h-[34px] w-full cursor-default items-center gap-2.5 rounded-[10px] px-2.5 py-1.5 text-left text-[13px] leading-[18px] font-medium outline-none select-none",
  "data-[disabled]:text-muted-foreground data-[disabled]:opacity-60",
  "data-[variant=destructive]:text-danger-ink",
  "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  "[&>svg]:mr-0 [&>svg:first-child]:size-4 [&>svg:not([class*='text-'])]:text-ink-2",
  "data-[highlighted]:[&>svg:first-child:not([class*='text-'])]:text-blue-ink data-[variant=destructive]:[&>svg]:text-danger-ink!",
);

export const popupLabel = "px-2.5 pt-1.5 pb-1 text-[11px] leading-4 font-semibold text-muted-foreground";
export const popupSeparator = "mx-2.5 my-1.5 h-px bg-border";

/** Moves the highlight to the row under the pointer or the focus, or fades it out. */
export function placeHighlight(root: HTMLElement, target: EventTarget | null) {
  const row = target instanceof Element ? target.closest<HTMLElement>("[data-row]") : null;
  for (const mark of root.querySelectorAll<HTMLElement>("[data-row-mark]")) {
    const region = mark.parentElement!;
    if (!row || row.closest("[data-rows]") !== region) {
      mark.removeAttribute("data-on");
      continue;
    }
    let x = 0;
    let y = 0;
    for (let n: HTMLElement | null = row; n && n !== region; n = n.offsetParent as HTMLElement | null) {
      x += n.offsetLeft;
      y += n.offsetTop;
    }
    // The first one appears in its place, the next ones glide
    const appears = !mark.hasAttribute("data-on");
    if (appears) mark.style.transition = "opacity 100ms";
    mark.style.width = `${row.offsetWidth}px`;
    mark.style.height = `${row.offsetHeight}px`;
    mark.style.transform = `translate(${x}px, ${y}px)`;
    mark.dataset.tone = row.dataset.variant ?? "";
    mark.setAttribute("data-on", "");
    if (appears) {
      void mark.offsetWidth;
      mark.style.transition = "";
    }
  }
}

function RowMark() {
  return (
    <span
      aria-hidden
      data-row-mark=""
      className="pointer-events-none absolute top-0 left-0 rounded-[10px] bg-blue-soft opacity-0 transition-[transform,opacity] duration-[140ms] ease-out-quint data-[on]:opacity-100 data-[tone=destructive]:bg-danger-soft"
    />
  );
}

/** Rows with one gliding highlight. With `scroll`, the end fades while there is more. */
export function RowRegion({
  scroll,
  className,
  children,
}: {
  scroll?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const rows = (
    <div data-rows="" className={cn("relative", className)}>
      <RowMark />
      {children}
    </div>
  );
  if (!scroll) return rows;
  return (
    <div className="relative flex min-h-0 flex-col">
      <div ref={watchScrollEdges} className="scroll-fade peer min-h-0 overflow-y-auto overscroll-contain">
        {rows}
      </div>
      <ChevronDown
        aria-hidden
        className="pointer-events-none absolute bottom-0 left-1/2 size-4 -translate-x-1/2 text-ink-2 opacity-0 transition-opacity peer-data-[more-below]:opacity-100"
      />
    </div>
  );
}

/** How a chosen row looks: a check, or a switch or box where more than one can be on */
export type RowMarkKind = "check" | "switch" | "checkbox";

export interface RowParts {
  icon?: IconLike;
  /** Second line */
  sub?: React.ReactNode;
  /** What is set now, at the right. It gives way, the label is never cut. */
  value?: React.ReactNode;
  /** "⌘C" or ["Ctrl", "C"] */
  keys?: string | string[];
  checked?: boolean;
  mark?: RowMarkKind;
  /** Runs now: a spinner in place of the icon. Say what runs in the label. */
  running?: boolean;
  /** Why it is disabled, below the label */
  reason?: React.ReactNode;
}

function CheckedMark({ checked, mark = "check" }: { checked: boolean; mark?: RowMarkKind }) {
  if (mark === "switch") {
    return (
      <span className={cn("ml-auto flex h-5 w-[34px] shrink-0 items-center rounded-full p-0.5 transition-colors", checked ? "bg-lead" : "bg-track")}>
        <span className={cn("size-4 rounded-full bg-white shadow-[0_1px_3px_#0b143040] transition-transform duration-200 ease-out-quint", checked && "translate-x-3.5")} />
      </span>
    );
  }
  if (mark === "checkbox") {
    return (
      <span className={cn("ml-auto grid size-4 shrink-0 place-items-center rounded-[5px]", checked ? "bg-primary text-white" : "border-[1.5px] border-muted-foreground/50")}>
        {checked && <Check className="motion-mark size-3" strokeWidth={3} />}
      </span>
    );
  }
  return checked ? <Check className="ml-auto size-4 text-blue-ink" /> : null;
}

export function RowContent({
  icon,
  sub,
  value,
  keys,
  checked,
  mark,
  running,
  reason,
  children,
}: RowParts & { children: React.ReactNode }) {
  const line = reason ?? sub;
  const hasValue = value !== undefined && value !== null && value !== "";
  return (
    <>
      {running ? <Spinner className="text-blue-ink" /> : icon && renderIcon(icon)}
      <span className={cn("min-w-0", hasValue ? "shrink-0" : "flex-1")}>
        <span data-row-label="" className="block max-w-72 truncate">{children}</span>
        {line && <span className="block text-xs leading-4 font-normal text-muted-foreground">{line}</span>}
      </span>
      {hasValue && (
        // What follows stands right beside it
        <span className="ml-auto max-w-32 min-w-0 truncate pl-3 text-xs font-normal text-muted-foreground [&~*]:ml-0">{value}</span>
      )}
      {keys && <Keys keys={keys} className="ml-auto pl-3" />}
      {checked !== undefined && <CheckedMark checked={checked} mark={mark} />}
    </>
  );
}

const hasParts = (p: RowParts) =>
  p.icon !== undefined || p.sub !== undefined || p.value !== undefined || p.keys !== undefined ||
  p.checked !== undefined || p.running !== undefined || p.reason !== undefined;

/** What the menu is about. A string of an icon as `lead` gets the blue plate. */
export function MenuHeader({ lead, title, subtitle }: MenuHeaderProps) {
  return (
    <div data-slot="menu-header" className="flex shrink-0 items-center gap-2.5 px-2 pt-1.5 pb-2">
      {lead && (React.isValidElement(lead) ? lead : <Plate icon={lead} />)}
      <div className="min-w-0 max-w-72">
        <div className="truncate text-[13px] leading-[18px] font-semibold">{title}</div>
        {subtitle && <div className="truncate text-xs leading-4 text-muted-foreground">{subtitle}</div>}
      </div>
    </div>
  );
}

/* ---------- One list of items for both menus ---------- */

export interface MenuHeaderProps {
  /** An icon, or an element of 32 px such as `<AppTile>` or a coloured `<Plate>` */
  lead?: IconLike;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
}

export interface MenuAction extends RowParts {
  label: string;
  onSelect?: () => void;
  disabled?: boolean;
  danger?: boolean;
  /** Keep the menu open after a click, for choices of which more than one can be on */
  stay?: boolean;
  /** The action opens a field that needs the focus, such as Rename: don't give it back to the button */
  takesFocus?: boolean;
  /** Submenu */
  groups?: MenuGroup[];
  /** Own content of the submenu, such as a `DatePanel` */
  panel?: React.ReactNode;
}

export interface MenuGroup {
  label?: string;
  items: (MenuAction | false | null | undefined)[];
}

/** Everything a menu says, for `<DropdownMenuContent menu={...}>` and `<ContextMenuContent menu={...}>`. */
export interface MenuDef {
  header?: MenuHeaderProps;
  /** Up to 3 of the most used actions. Not repeated below. */
  tiles?: (MenuAction | false | null | undefined)[];
  groups: MenuGroup[];
  /** Last, apart, and always in sight */
  danger?: (MenuAction | false | null | undefined)[];
}

const present = <T,>(items: (T | false | null | undefined)[] | undefined) =>
  (items ?? []).filter(Boolean) as T[];

/* ---------- The menus themselves ---------- */

type Primitive = Pick<
  typeof DropdownMenuPrimitive,
  | "Portal" | "Content" | "Item" | "CheckboxItem" | "RadioItem" | "RadioGroup" | "ItemIndicator"
  | "Label" | "Separator" | "Group" | "Sub" | "SubTrigger" | "SubContent"
>;
type Props<K extends keyof Primitive> = React.ComponentProps<Primitive[K]>;

/** Below this width a submenu has no room beside its menu, so it takes its place. */
const PAGES_BELOW = 560;

interface Page {
  id: string;
  label: string;
  trigger: HTMLElement;
}

interface MenuState {
  console?: boolean;
  /** Submenus are pages */
  paged: boolean;
  stack: Page[];
  host: HTMLElement | null;
  push: (page: Page) => void;
  back: () => boolean;
  keepFocus: () => void;
}

const MenuContext = React.createContext<MenuState | null>(null);
const SubContext = React.createContext<string>("");
const useMenu = () => React.useContext(MenuContext)!;

export interface MenuContentExtras {
  /** All items as data. Give a function to build them only when the menu opens. */
  menu?: MenuDef | (() => MenuDef);
  /** Above and below the part that scrolls */
  header?: React.ReactNode;
  footer?: React.ReactNode;
  console?: boolean;
}

/** The parts of a menu on top of Radix's dropdown or context menu, so both look and work the same. */
export function createMenu(P: Primitive, slot: "dropdown-menu" | "context-menu") {
  function Item({
    className,
    variant = "default",
    inset,
    children,
    icon,
    sub,
    value,
    keys,
    checked,
    mark,
    running,
    reason,
    disabled,
    ...props
  }: Props<"Item"> & RowParts & { variant?: "default" | "destructive"; inset?: boolean }) {
    const parts = { icon, sub, value, keys, checked, mark, running, reason };
    const shared = {
      "data-slot": `${slot}-item`,
      "data-row": "",
      "data-variant": variant,
      disabled: disabled || running || reason !== undefined,
      className: cn(popupRow, inset && "pl-9", running && "data-[disabled]:opacity-100", className),
      ...props,
    };
    const content = hasParts(parts) ? <RowContent {...parts}>{children}</RowContent> : children;
    return checked === undefined ? (
      <P.Item {...shared}>{content}</P.Item>
    ) : (
      <P.CheckboxItem {...shared} checked={checked}>{content}</P.CheckboxItem>
    );
  }

  function CheckboxItem({ className, children, checked, ...props }: Props<"CheckboxItem">) {
    return (
      <P.CheckboxItem data-slot={`${slot}-checkbox-item`} data-row="" className={cn(popupRow, className)} checked={checked} {...props}>
        {children}
        <CheckedMark checked={checked === true} mark="checkbox" />
      </P.CheckboxItem>
    );
  }

  function RadioItem({
    className,
    children,
    icon,
    sub,
    ...props
  }: Props<"RadioItem"> & Pick<RowParts, "icon" | "sub">) {
    return (
      <P.RadioItem data-slot={`${slot}-radio-item`} data-row="" className={cn(popupRow, className)} {...props}>
        {icon || sub ? <RowContent icon={icon} sub={sub}>{children}</RowContent> : children}
        <P.ItemIndicator className="ml-auto pl-2">
          <Check className="size-4 text-blue-ink" />
        </P.ItemIndicator>
      </P.RadioItem>
    );
  }

  function Label({ className, inset, ...props }: Props<"Label"> & { inset?: boolean }) {
    return <P.Label data-slot={`${slot}-label`} className={cn(popupLabel, inset && "pl-9", className)} {...props} />;
  }

  function Separator({ className, ...props }: Props<"Separator">) {
    return <P.Separator data-slot={`${slot}-separator`} className={cn(popupSeparator, className)} {...props} />;
  }

  /** Up to 3 actions side by side. Left and Right move between them, Down goes to the rows. */
  function Tiles({ children }: { children: React.ReactNode }) {
    return (
      <RowRegion className="grid shrink-0 auto-cols-fr grid-flow-col gap-1.5">{children}</RowRegion>
    );
  }

  function Tile({
    className,
    icon,
    keys,
    checked,
    children,
    ...props
  }: Props<"Item"> & Pick<RowParts, "icon" | "keys" | "checked">) {
    const shared = {
      "data-slot": `${slot}-tile`,
      "data-row": "",
      "data-tile": "",
      className: cn(
        "relative z-[1] flex h-[50px] min-w-[68px] cursor-default flex-col items-center justify-center gap-1 rounded-xl bg-well px-1.5 text-xs leading-4 font-semibold text-ink-2 outline-none select-none",
        "data-[highlighted]:bg-transparent data-[highlighted]:text-blue-ink data-[disabled]:opacity-50 [&_svg]:size-[17px]",
        checked && "bg-blue-soft text-blue-ink [&_svg]:fill-current",
        className,
      ),
      onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
        if (!step && e.key !== "ArrowDown") return;
        const root = e.currentTarget.closest("[role=menu]")!;
        const tiles = [...root.querySelectorAll<HTMLElement>("[data-tile]:not([data-disabled])")];
        const next = step
          ? tiles[(tiles.indexOf(e.currentTarget) + step + tiles.length) % tiles.length]
          : root.querySelector<HTMLElement>("[data-row]:not([data-tile], [data-disabled])");
        if (!next) return;
        e.preventDefault();
        next.focus();
      },
      ...props,
    };
    const content = (
      <>
        {icon && renderIcon(icon)}
        <span className="flex max-w-full items-center gap-1.5">
          <span className="truncate">{children}</span>
          {keys && <span className="font-medium text-muted-foreground">{keys}</span>}
        </span>
      </>
    );
    return checked === undefined ? (
      <P.Item {...shared}>{content}</P.Item>
    ) : (
      <P.CheckboxItem {...shared} checked={checked}>{content}</P.CheckboxItem>
    );
  }

  function Sub({ children, ...props }: Props<"Sub">) {
    const { paged } = useMenu();
    const id = React.useId();
    if (paged) return <SubContext value={id}>{children}</SubContext>;
    return <P.Sub {...props}>{children}</P.Sub>;
  }

  function SubTrigger({
    className,
    inset,
    children,
    icon,
    sub,
    value,
    disabled,
    reason,
    ...props
  }: Props<"SubTrigger"> & { inset?: boolean } & Pick<RowParts, "icon" | "sub" | "value" | "reason">) {
    const { paged, push } = useMenu();
    const id = React.useContext(SubContext);
    const parts = { icon, sub, value, reason };
    const shared = {
      "data-slot": `${slot}-sub-trigger`,
      "data-row": "",
      disabled: disabled || reason !== undefined,
      className: cn(popupRow, "data-[state=open]:bg-blue-soft", inset && "pl-9", className),
      ...props,
    };
    const content = (
      <>
        {hasParts(parts) ? <RowContent {...parts}>{children}</RowContent> : children}
        <ChevronRight className="ml-auto size-3.5 text-muted-foreground" />
      </>
    );
    if (!paged) return <P.SubTrigger {...shared}>{content}</P.SubTrigger>;

    const open = (trigger: HTMLElement) =>
      push({
        id,
        trigger,
        label: (trigger.querySelector("[data-row-label]") ?? trigger).textContent ?? "",
      });
    return (
      <P.Item
        {...shared}
        aria-haspopup="menu"
        onSelect={(e) => {
          e.preventDefault();
          open(e.currentTarget as HTMLElement);
        }}
        onKeyDown={(e) => {
          if (e.key !== "ArrowRight") return;
          e.preventDefault();
          open(e.currentTarget);
        }}
      >
        {content}
      </P.Item>
    );
  }

  function SubContent({ className, children, sideOffset = 12, alignOffset = -6, ...props }: Props<"SubContent">) {
    const { paged, stack, host, back, console } = useMenu();
    const id = React.useContext(SubContext);
    if (paged) {
      const page = stack.find((p) => p.id === id);
      if (!page || !host) return null;
      return createPortal(
        <div hidden={stack[stack.length - 1].id !== id} className="motion-step flex min-h-0 flex-col">
          <RowRegion className="shrink-0">
            <P.Item
              data-row=""
              className={popupRow}
              onSelect={(e) => {
                e.preventDefault();
                back();
              }}
            >
              <ChevronLeft />
              {page.label}
            </P.Item>
          </RowRegion>
          <div className={cn(popupSeparator, "shrink-0")} />
          <RowRegion scroll>{children}</RowRegion>
        </div>,
        host,
      );
    }
    return (
      <P.Portal>
        <P.SubContent
          data-slot={`${slot}-sub-content`}
          sideOffset={sideOffset}
          alignOffset={alignOffset}
          collisionPadding={8}
          onFocus={(e) => {
            if (e.currentTarget.contains(e.target)) placeHighlight(e.currentTarget, e.target);
          }}
          className={cn(
            popupSurface(console),
            "motion-submenu flex max-h-(--radix-popper-available-height) max-w-[calc(100vw-16px)] min-w-44 flex-col overflow-hidden p-1.5",
            className,
          )}
          {...props}
        >
          <RowRegion scroll>{children}</RowRegion>
        </P.SubContent>
      </P.Portal>
    );
  }

  function renderAction(action: MenuAction, key: React.Key, keepFocus: () => void) {
    const { label, onSelect, disabled, danger, stay, takesFocus, groups, panel, ...parts } = action;
    if (groups || panel) {
      return (
        <Sub key={key}>
          <SubTrigger icon={parts.icon} sub={parts.sub} value={parts.value} reason={parts.reason} disabled={disabled}>
            {label}
          </SubTrigger>
          <SubContent>{panel ?? <Groups groups={groups!} />}</SubContent>
        </Sub>
      );
    }
    return (
      <Item
        key={key}
        {...parts}
        disabled={disabled}
        variant={danger ? "destructive" : "default"}
        onSelect={(e) => {
          if (stay) e.preventDefault();
          if (takesFocus) keepFocus();
          onSelect?.();
        }}
      >
        {label}
      </Item>
    );
  }

  /** Groups of items with lines between them. Empty groups leave no line. */
  function Groups({ groups }: { groups: MenuGroup[] }) {
    const { keepFocus } = useMenu();
    return groups
      .map((group) => ({ label: group.label, items: present(group.items) }))
      .filter((group) => group.items.length > 0)
      .map((group, i) => (
        <P.Group key={i}>
          {i > 0 && <Separator />}
          {group.label && <Label>{group.label}</Label>}
          {group.items.map((action, j) => renderAction(action, j, keepFocus))}
        </P.Group>
      ));
  }

  interface Control {
    back: () => boolean;
    skipFocus: boolean;
  }

  /** Mounted only while the menu is open */
  function Body({
    control,
    menu,
    header,
    footer,
    console,
    children,
  }: MenuContentExtras & { control: React.RefObject<Control>; children?: React.ReactNode }) {
    const [def] = React.useState(() => (typeof menu === "function" ? menu : null));
    const list = def ? def() : (menu as MenuDef | undefined);
    const [paged] = React.useState(() => window.innerWidth < PAGES_BELOW);
    const [stack, setStack] = React.useState<Page[]>([]);
    const [host, setHost] = React.useState<HTMLElement | null>(null);
    const shown = React.useRef(stack);

    const back = () => {
      if (stack.length === 0) return false;
      setStack(stack.slice(0, -1));
      return true;
    };
    const keepFocus = () => {
      control.current.skipFocus = true;
    };
    React.useLayoutEffect(() => {
      control.current.back = back;
      control.current.skipFocus = false;
    });
    React.useEffect(() => {
      const before = shown.current;
      shown.current = stack;
      if (stack.length > before.length) {
        host?.querySelector<HTMLElement>(":scope > :not([hidden]) [data-row]")?.focus();
      } else if (stack.length < before.length) {
        before[before.length - 1].trigger.focus();
      }
    }, [stack, host]);

    const tiles = present(list?.tiles);
    const danger = present(list?.danger);
    const hasGroups = list?.groups.some((g) => present(g.items).length > 0);
    return (
      <MenuContext value={{ console, paged, stack, host, back, keepFocus, push: (page) => setStack([...stack, page]) }}>
        <div hidden={stack.length > 0} className="flex min-h-0 flex-col">
          {list?.header && <MenuHeader {...list.header} />}
          {header}
          {tiles.length > 0 && (
            <>
              <Tiles>
                {tiles.map((t) => (
                  <Tile
                    key={t.label}
                    icon={t.icon}
                    keys={t.keys}
                    checked={t.checked}
                    disabled={t.disabled || t.reason !== undefined}
                    onSelect={(e) => {
                      if (t.stay) e.preventDefault();
                      if (t.takesFocus) keepFocus();
                      t.onSelect?.();
                    }}
                  >
                    {t.label}
                  </Tile>
                ))}
              </Tiles>
              {(hasGroups || danger.length > 0) && <Separator className="shrink-0" />}
            </>
          )}
          {(children || hasGroups) && (
            <RowRegion scroll>
              {list && <Groups groups={list.groups} />}
              {children}
            </RowRegion>
          )}
          {danger.length > 0 && (
            <>
              {hasGroups && <Separator className="shrink-0" />}
              <RowRegion className="shrink-0">
                {danger.map((action, i) => renderAction({ danger: true, ...action }, i, keepFocus))}
              </RowRegion>
            </>
          )}
          {footer}
        </div>
        <div ref={setHost} hidden={stack.length === 0} className="flex min-h-0 flex-col" />
      </MenuContext>
    );
  }

  function Content({
    className,
    sideOffset = 6,
    children,
    menu,
    header,
    footer,
    console,
    onEscapeKeyDown,
    onCloseAutoFocus,
    onKeyDown,
    ...props
  }: Props<"Content"> & MenuContentExtras) {
    const control = React.useRef<Control>({ back: () => false, skipFocus: false });
    return (
      <P.Portal>
        <P.Content
          data-slot={`${slot}-content`}
          {...(slot === "dropdown-menu" && { sideOffset })}
          collisionPadding={8}
          onFocus={(e) => {
            // The focus of a submenu arrives here too: its row stays lit
            if (e.currentTarget.contains(e.target)) placeHighlight(e.currentTarget, e.target);
          }}
          onEscapeKeyDown={(e) => {
            if (control.current.back()) e.preventDefault();
            else onEscapeKeyDown?.(e);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" && !e.defaultPrevented && control.current.back()) e.preventDefault();
            else onKeyDown?.(e);
          }}
          onCloseAutoFocus={(e) => {
            if (control.current.skipFocus) e.preventDefault();
            onCloseAutoFocus?.(e);
          }}
          className={cn(
            popupSurface(console),
            "motion-popup flex max-h-(--radix-popper-available-height) max-w-[calc(100vw-16px)] min-w-48 flex-col overflow-hidden p-1.5",
            className,
          )}
          {...props}
        >
          <Body control={control} menu={menu} header={header} footer={footer} console={console}>
            {children}
          </Body>
        </P.Content>
      </P.Portal>
    );
  }

  return { Content, Item, CheckboxItem, RadioItem, Label, Separator, Tiles, Tile, Groups, Sub, SubTrigger, SubContent };
}

/** A field at the top of a menu or submenu. Down goes to the first row. */
export function MenuSearch({ className, onKeyDown, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type="text"
      autoComplete="off"
      spellCheck={false}
      className={cn(
        "mb-1.5 h-9 w-full rounded-xl border border-input bg-card px-3 text-[13px] outline-none placeholder:text-muted-foreground focus:border-ring focus:ring-1 focus:ring-ring",
        className,
      )}
      onKeyDown={(e) => {
        onKeyDown?.(e);
        if (e.key === "Escape" || e.key === "Tab") return;
        // Radix would take letters as a search for an item
        e.stopPropagation();
        if (e.key !== "ArrowDown") return;
        e.preventDefault();
        e.currentTarget
          .closest("[role=menu]")
          ?.querySelector<HTMLElement>("[data-row]:not([data-disabled])")
          ?.focus();
      }}
      {...props}
    />
  );
}
