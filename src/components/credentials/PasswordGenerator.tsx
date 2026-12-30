import { useEffect, useId, useState } from "react";
import { ChevronDown, Dices, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogFoot, DialogHead } from "@/components/ui/dialog";
import { Collapse } from "@/components/ui/motion";
import { NumberField } from "@/components/ui/number-field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Tip } from "@/components/ui/tooltip";
import { usePasswordGenerator } from "@/hooks/usePasswordGenerator";
import type { PasswordOptions } from "@/lib/credentialSecret";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { CopyButton } from "./CopyButton";
import { scoreOfBits, StrengthMeter } from "./StrengthMeter";

const CHARACTER_TYPES: { key: keyof PasswordOptions; label: string }[] = [
  { key: "uppercase", label: "A to Z" },
  { key: "lowercase", label: "a to z" },
  { key: "numbers", label: "0 to 9" },
  { key: "symbols", label: "Symbols" },
];

const SEPARATORS = [
  ["-", "Dash"],
  [" ", "Space"],
  [".", "Period"],
  ["_", "Underscore"],
];

/** In a password field: the dice open it, and it fills the field. */
export function PasswordGenerator({ onUsePassword }: { onUsePassword: (password: string) => void }) {
  const { generate, keep, result } = usePasswordGenerator();
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) void generate();
      }}
    >
      <Tip label="Make a password">
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label="Generate"
            className="grid size-7 shrink-0 place-items-center rounded-lg text-blue-ink outline-none hover:bg-track focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4"
          >
            <Dices />
          </button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent align="end" className="flex w-[340px] flex-col overflow-hidden p-0">
        <h3 className="px-4 pt-4 pb-3 font-display text-[17px] font-semibold">Password generator</h3>
        <div className="min-h-0 overflow-y-auto px-4 pb-1">
          <GeneratorPanel inline />
        </div>
        {/* Always in sight, the options scroll */}
        <div className="grid shrink-0 place-items-center px-4 pt-3 pb-4">
          <Button
            type="button"
            disabled={!result}
            onClick={() => {
              if (!result) return;
              keep(result.password);
              onUsePassword(result.password);
              setOpen(false);
            }}
          >
            Use this password
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** On its own, for a password that isn't saved here. */
export function GeneratorDialog({ onClose }: { onClose: () => void }) {
  const { result, generate, keep } = usePasswordGenerator();
  useEffect(() => {
    void generate();
  }, [generate]);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="md">
        <DialogHead lead={Dices} title="Password generator" description="Made on this computer. Nothing is saved." />
        <DialogBody>
          <GeneratorPanel />
        </DialogBody>
        <DialogFoot>
          <Button type="button" variant="ghost" onClick={() => void generate()}>
            <RefreshCw />
            Make another
          </Button>
          <CopyButton
            main
            value={result?.password ?? ""}
            label="password"
            text="Copy"
            disabled={!result}
            onCopied={() => result && keep(result.password)}
          />
        </DialogFoot>
      </DialogContent>
    </Dialog>
  );
}

/** `inline`: in the popover of a field, where the buttons stand beside the password. */
function GeneratorPanel({ inline }: { inline?: boolean }) {
  const { kind, password, passphrase, recent, result, error, generate, keep } = usePasswordGenerator();
  const id = useId();
  // A low window only has room for the most used options
  const [folded, setFolded] = useState(() => !!inline && window.innerHeight < 620);
  const enabledTypes = CHARACTER_TYPES.filter(({ key }) => password[key]).length;
  const bits = result && Math.floor(result.entropy_bits);

  return (
    <div className="min-w-0 space-y-3.5">
      <Segmented
        label="Kind"
        value={kind}
        onChange={(next) => void generate({ kind: next })}
        options={[
          { value: "password", label: "Characters" },
          { value: "passphrase", label: "Words" },
        ]}
        className="w-full *:flex-1 *:justify-center *:text-center"
      />

      <div className="rounded-2xl bg-well px-3.5 py-3">
        <p aria-live="polite" className="min-h-6 font-mono text-sm leading-6 font-medium break-all select-text">
          {result?.password ?? (error ? "Nothing was made" : "Making one")}
        </p>
        <div className="mt-1.5 flex min-h-7 items-center justify-between gap-2">
          {bits !== null && <StrengthMeter score={scoreOfBits(bits)} detail={`${bits} bits`} />}
          {inline && (
            <div className="ml-auto flex shrink-0 items-center gap-1">
              <Tip label="Make another">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => void generate()}
                  aria-label="Make another one"
                >
                  <RefreshCw />
                </Button>
              </Tip>
              {result && (
                <CopyButton value={result.password} label="password" compact onCopied={() => keep(result.password)} />
              )}
            </div>
          )}
        </div>
      </div>
      {error !== null && (
        <p role="alert" className="text-xs text-danger-ink">
          Couldn't make a password: {errorText(error)}
        </p>
      )}

      {kind === "password" ? (
        <div className="space-y-3">
          <Amount
            label="Length"
            min={8}
            max={64}
            value={password.length}
            onChange={(length) => void generate({ password: { length } })}
          />
          {folded && (
            <button
              type="button"
              aria-expanded={false}
              onClick={() => setFolded(false)}
              className="flex items-center gap-1.5 rounded text-[13px] text-ink-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              {enabledTypes === 1 ? "1 kind" : `${enabledTypes} kinds`} of characters
              <ChevronDown className="size-3.5" />
            </button>
          )}
          <Collapse open={!folded}>
            <div className="grid grid-cols-2 gap-x-2 gap-y-2.5">
              {CHARACTER_TYPES.map(({ key, label }) => (
                <Option
                  key={key}
                  label={label}
                  checked={password[key] === true}
                  // At least one type has to stay on
                  disabled={password[key] === true && enabledTypes === 1}
                  onChange={(checked) => void generate({ password: { [key]: checked } })}
                />
              ))}
              <Option
                label="Leave out look-alikes (0, O, l, 1, I)"
                checked={password.excludeAmbiguous}
                onChange={(excludeAmbiguous) => void generate({ password: { excludeAmbiguous } })}
                className="col-span-2"
              />
            </div>
          </Collapse>
        </div>
      ) : (
        <div className="space-y-3">
          <Amount
            label="Words"
            min={4}
            max={10}
            value={passphrase.words}
            onChange={(words) => void generate({ passphrase: { words } })}
          />
          <div className="flex items-center justify-between">
            <label htmlFor={`${id}-separator`} className="text-[13px] text-ink-2">
              Between the words
            </label>
            <Select
              value={passphrase.separator}
              onValueChange={(separator) => void generate({ passphrase: { separator } })}
            >
              <SelectTrigger id={`${id}-separator`} size="sm" className="w-32 text-[13px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SEPARATORS.map(([value, name]) => (
                  <SelectItem key={value} value={value}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Option
              label="Capital letters"
              checked={passphrase.capitalize}
              onChange={(capitalize) => void generate({ passphrase: { capitalize } })}
            />
            <Option
              label="Add a number"
              checked={passphrase.number}
              onChange={(number) => void generate({ passphrase: { number } })}
            />
          </div>
          <p className="text-xs text-muted-foreground">Easier to type and remember. Good for a master password.</p>
        </div>
      )}

      {recent.length > 0 && (
        <div className="space-y-1 border-t border-border pt-3">
          <h4 className="text-xs font-medium text-muted-foreground">Taken before, until the vault locks or Badami closes</h4>
          <ul className="max-h-32 overflow-y-auto">
            {recent.map(({ value, at }) => (
              <li key={at} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{value}</span>
                <CopyButton value={value} label="earlier password" compact />
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Amount({
  label,
  min,
  max,
  value,
  onChange,
}: {
  label: string;
  min: number;
  max: number;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <div>
      <div className="flex items-center justify-between">
        <span className="text-[13px] text-ink-2">{label}</span>
        <NumberField aria-label={label} value={value} onChange={onChange} min={min} max={max} className="h-8 w-[104px]" />
      </div>
      <Slider label={label} min={min} max={max} value={value} onChange={onChange} />
    </div>
  );
}

function Option({
  label,
  checked,
  disabled,
  onChange,
  className,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  className?: string;
}) {
  return (
    <label className={cn("flex cursor-pointer items-center gap-2 text-[13px]", className)}>
      <Checkbox checked={checked} disabled={disabled} onCheckedChange={(on) => onChange(on === true)} />
      {label}
    </label>
  );
}
