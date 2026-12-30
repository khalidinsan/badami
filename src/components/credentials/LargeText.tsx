import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { CopyButton } from "./CopyButton";

const NAMES: Record<string, string> = { " ": "space" };

/** Every character with its number, to type a password on another device. */
export function LargeText({ label, value, onClose }: { label: string; value: string; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>
            <span className="font-semibold text-blue-ink">Digits are blue</span>,{" "}
            <span className="font-semibold text-almond-ink">symbols are orange</span>. Look around before you
            leave this open.
          </DialogDescription>
        </DialogHeader>
        <ol className="flex flex-wrap gap-1.5" aria-label={`${label}, character by character`}>
          {Array.from(value).map((character, i) => (
            <li
              key={i}
              className="flex w-11 flex-col items-center rounded-xl bg-well pt-1.5 pb-1"
              aria-label={NAMES[character] ?? character}
            >
              <span
                className={cn(
                  "font-mono text-2xl leading-8 font-semibold",
                  /\d/.test(character) ? "text-blue-ink" : !/\p{L}/u.test(character) && "text-almond-ink",
                )}
              >
                {character === " " ? "␣" : character}
              </span>
              <span className="text-[11px] text-muted-foreground tabular-nums">{i + 1}</span>
            </li>
          ))}
        </ol>
        <CopyButton value={value} label={label} text="Copy" className="justify-self-start" />
      </DialogContent>
    </Dialog>
  );
}
