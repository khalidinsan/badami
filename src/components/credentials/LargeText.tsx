import { ZoomIn } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFoot, DialogHead } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { CopyButton } from "./CopyButton";

const NAMES: Record<string, string> = { " ": "space" };

/** Every character with its number, to type a password on another device. */
export function LargeText({
  label,
  of,
  value,
  onClose,
}: {
  label: string;
  /** The item it belongs to */
  of?: string;
  value: string;
  onClose: () => void;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="xl">
        <DialogHead
          lead={ZoomIn}
          title={of ? `${label} of “${of}”` : label}
          description={
            <>
              To type it on another device. <span className="font-semibold text-blue-ink">Digits are blue</span>,{" "}
              <span className="font-semibold text-almond-ink">symbols are orange</span>.
            </>
          }
        />
        <DialogBody>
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
        </DialogBody>
        <DialogFoot>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <CopyButton main value={value} label={label} text="Copy" />
        </DialogFoot>
      </DialogContent>
    </Dialog>
  );
}
