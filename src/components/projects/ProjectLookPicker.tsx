import { useRef, useState, type KeyboardEvent } from "react";
import { Check, ImageUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SearchField } from "@/components/ui/field";
import { Tip } from "@/components/ui/tooltip";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { isProjectImage, projectImageFrom } from "./projectImage";
import { PROJECT_COLORS, PROJECT_ICON_GROUPS } from "./projectLook";

const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

/** Arrow keys move between the buttons of a grid, by where they are on screen. */
function moveFocus(e: KeyboardEvent<HTMLElement>) {
  const [dx, dy] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key] ?? [0, 0];
  if (!dx && !dy) return;
  e.preventDefault();
  const buttons = [...e.currentTarget.querySelectorAll("button")];
  const at = buttons.indexOf(e.target as HTMLButtonElement);
  if (dx) return buttons[at + dx]?.focus();
  const from = buttons[at].getBoundingClientRect();
  const distance = (button: HTMLElement) => {
    const { left, top } = button.getBoundingClientRect();
    const rows = (top - from.top) * dy;
    return rows > 4 ? rows * 100 + Math.abs(left - from.left) : Infinity;
  };
  const next = buttons.reduce((a, b) => (distance(b) < distance(a) ? b : a));
  if (distance(next) < Infinity) next.focus();
}

/** Icon and colour of a project. */
export function ProjectLookPicker({
  icon,
  color,
  onChange,
}: {
  icon: string;
  color: string;
  onChange: (look: { icon?: string; color?: string }) => void;
}) {
  const [query, setQuery] = useState("");
  // Stays in the list when another icon is tried
  const [own, setOwn] = useState(isProjectImage(icon) ? icon : null);
  const [reading, setReading] = useState(false);
  const [failure, setFailure] = useState("");
  const input = useRef<HTMLInputElement>(null);

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setReading(true);
    setFailure("");
    try {
      const image = await projectImageFrom(file);
      setOwn(image);
      setQuery("");
      onChange({ icon: image });
    } catch (err) {
      setFailure(errorText(err));
    } finally {
      setReading(false);
    }
  };

  // The chosen icon can be further down when a project is edited
  const isFirst = useRef(true);
  const showChosen = (button: HTMLButtonElement | null) => {
    if (!button || !isFirst.current) return;
    isFirst.current = false;
    const list = button.closest<HTMLElement>("[data-icons]");
    if (list) list.scrollTop = button.offsetTop - list.clientHeight / 2;
  };

  const search = query.trim().toLowerCase();
  const groups = PROJECT_ICON_GROUPS.map(({ label, icons }) => ({
    label,
    icons: Object.entries(icons).filter(([name, { words }]) =>
      `${name} ${words} ${label}`.toLowerCase().includes(search),
    ),
  })).filter((group) => group.icons.length > 0);
  const names = groups.flatMap((group) => group.icons.map(([name]) => name));
  const showOwn = own !== null && !search;
  const iconStop = names.includes(icon) || (showOwn && icon === own) ? icon : names[0];
  const colorStop = color in PROJECT_COLORS ? color : Object.keys(PROJECT_COLORS)[0];

  return (
    <div className="rounded-2xl bg-well p-2.5">
      <div className="flex items-center gap-2">
        <SearchField
          value={query}
          onChange={setQuery}
          label="Search 80 icons"
          className="flex-1"
          // Enter would send the form
          onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
        />
        <Button type="button" variant="outline" loading={reading} onClick={() => input.current?.click()}>
          <ImageUp />
          {reading ? "Reading" : own ? "Replace" : "Upload"}
        </Button>
        <input
          ref={input}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/svg+xml,image/gif,.ico"
          aria-label="Upload an own icon"
          className="hidden"
          onChange={(e) => {
            void upload(e.target.files?.[0]);
            // So that the same file can be chosen again
            e.target.value = "";
          }}
        />
      </div>
      {failure && (
        <p role="alert" className="px-1.5 pt-2 text-xs text-danger-ink">
          {failure}
        </p>
      )}
      <div
        data-icons
        role="group"
        aria-label="Icon"
        onKeyDown={moveFocus}
        className="relative mt-2 h-[156px] overflow-y-auto overscroll-contain"
      >
        {showOwn && (
          <div className="pb-1.5">
            <p className="px-1.5 py-1 text-[11px] font-semibold text-muted-foreground">Yours</p>
            <button
              ref={own === icon ? showChosen : undefined}
              type="button"
              aria-label="Your own icon"
              aria-pressed={icon === own}
              tabIndex={icon === own ? 0 : -1}
              className={cn(
                "press ml-1 block size-9 overflow-hidden rounded-[10px] outline-none focus-visible:ring-2 focus-visible:ring-ring",
                PROJECT_COLORS[colorStop].className,
                icon === own && "ring-2 ring-primary ring-offset-2 ring-offset-well",
              )}
              onClick={() => onChange({ icon: own })}
            >
              <img src={own} alt="" draggable={false} className="size-full object-cover" />
            </button>
          </div>
        )}
        {groups.map(({ label, icons }) => (
          <div key={label} className="pb-1.5">
            <p className="px-1.5 py-1 text-[11px] font-semibold text-muted-foreground">{label}</p>
            <div className="grid grid-cols-10">
              {icons.map(([name, { Icon }]) => (
                <button
                  key={name}
                  ref={name === icon ? showChosen : undefined}
                  type="button"
                  aria-label={`${capital(name)} icon`}
                  aria-pressed={icon === name}
                  title={capital(name)}
                  tabIndex={name === iconStop ? 0 : -1}
                  className={cn(
                    "press mx-auto grid size-9 place-items-center rounded-[10px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                    icon === name ? cn("text-white", PROJECT_COLORS[colorStop].className) : "text-ink-2 hover:bg-track hover:text-foreground",
                  )}
                  onClick={() => onChange({ icon: name })}
                >
                  <Icon className="size-[18px]" />
                </button>
              ))}
            </div>
          </div>
        ))}
        {groups.length === 0 && (
          <p className="grid h-full place-items-center text-[13px] text-muted-foreground">
            No icon for “{query.trim()}”. Try another word.
          </p>
        )}
      </div>
      <div aria-hidden className="mx-1 my-2.5 h-px bg-border" />
      <div role="group" aria-label="Color" onKeyDown={moveFocus} className="grid grid-cols-9 gap-y-2">
        {Object.entries(PROJECT_COLORS).map(([value, { label, className }]) => (
          <Tip key={value} label={label}>
            <button
              type="button"
              aria-label={label}
              aria-pressed={color === value}
              tabIndex={value === colorStop ? 0 : -1}
              className={cn(
                "press mx-auto grid size-7 place-items-center rounded-full text-white outline-none hover:brightness-110 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card",
                className,
              )}
              onClick={() => onChange({ color: value })}
            >
              {color === value && <Check className="motion-mark size-4" strokeWidth={3} />}
            </button>
          </Tip>
        ))}
      </div>
    </div>
  );
}
