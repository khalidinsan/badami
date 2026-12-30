import { DropdownMenu as MenuPrimitive } from "radix-ui";
import { popupLabel } from "@/components/ui/menu";
import { Tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const NAMES = ["default", "gray", "brown", "red", "orange", "yellow", "green", "blue", "purple", "pink"];
const COLUMNS = 5;

interface Choice {
  /** "default" for none */
  value: string;
  onChange: (color: string) => void;
}

/** Colors of the text and of what is behind it. Goes into a dropdown menu, or into one of its submenus. */
export function ColorGrid({ text, background }: { text?: Choice; background?: Choice }) {
  const grid = (label: string, choice: Choice, style: (name: string) => React.CSSProperties) => (
    <MenuPrimitive.Group aria-label={label}>
      <MenuPrimitive.Label className={popupLabel}>{label}</MenuPrimitive.Label>
      <div className="grid grid-cols-5 gap-1.5 px-2 pb-2">
        {NAMES.map((name) => {
          const title = name[0].toUpperCase() + name.slice(1);
          return (
            <Tip key={name} label={title} side="top">
              <MenuPrimitive.CheckboxItem
                aria-label={`${label}: ${title}`}
                data-swatch=""
                checked={choice.value === name}
                onSelect={() => choice.onChange(name)}
                onKeyDown={moveInGrid}
                style={style(name)}
                className={cn(
                  "grid size-8 cursor-default place-items-center rounded-[10px] bg-well text-sm font-bold outline-none data-[highlighted]:ring-2 data-[highlighted]:ring-ring/50",
                  "data-[state=checked]:ring-2 data-[state=checked]:ring-primary data-[state=checked]:ring-inset",
                )}
              >
                A
              </MenuPrimitive.CheckboxItem>
            </Tip>
          );
        })}
      </div>
    </MenuPrimitive.Group>
  );
  return (
    <div className="w-[214px]">
      {text && grid("Text", text, (name) => ({ color: name === "default" ? undefined : `var(--note-${name})` }))}
      {background &&
        grid("Background", background, (name) => ({
          backgroundColor: name === "default" ? undefined : `var(--note-${name}-soft)`,
        }))}
    </div>
  );
}

/** Left and right go to the next color, up and down to the next row. */
function moveInGrid(e: React.KeyboardEvent<HTMLElement>) {
  const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: COLUMNS, ArrowUp: -COLUMNS }[e.key];
  if (!step) return;
  const all = [...e.currentTarget.closest("[role=menu]")!.querySelectorAll<HTMLElement>("[data-swatch]")];
  const at = all.indexOf(e.currentTarget);
  // From the first color, Left goes back to the menu
  if (e.key === "ArrowLeft" && at === 0) return;
  e.preventDefault();
  e.stopPropagation();
  all[Math.max(0, Math.min(at + step, all.length - 1))].focus();
}
