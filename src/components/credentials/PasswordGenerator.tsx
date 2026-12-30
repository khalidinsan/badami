import { useEffect, useId, useState } from "react";
import { Dices, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { usePasswordGenerator } from "@/hooks/usePasswordGenerator";
import type { PasswordOptions } from "@/lib/credentialSecret";
import { errorText } from "@/lib/errors";
import { CopyButton } from "./CopyButton";
import { scoreOfBits, StrengthMeter } from "./StrengthMeter";

const CHARACTER_TYPES: { key: keyof PasswordOptions; label: string }[] = [
  { key: "uppercase", label: "Uppercase (A-Z)" },
  { key: "lowercase", label: "Lowercase (a-z)" },
  { key: "numbers", label: "Numbers (0-9)" },
  { key: "symbols", label: "Symbols (!@#)" },
];

const SEPARATORS = [
  ["-", "Hyphen"],
  [" ", "Space"],
  [".", "Period"],
  ["_", "Underscore"],
];

/** In a form, beside the field it fills. */
export function PasswordGenerator({ onUsePassword }: { onUsePassword: (password: string) => void }) {
  const { generate } = usePasswordGenerator();
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) void generate();
      }}
    >
      <PopoverTrigger asChild>
        <Button type="button" variant="secondary" size="xs">
          <Dices />
          Generate
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={12}
        className="max-h-(--radix-popover-content-available-height) w-80 overflow-y-auto p-4"
      >
        <h3 className="mb-3 font-display text-[17px] font-semibold">Password generator</h3>
        <GeneratorPanel
          onUse={(password) => {
            onUsePassword(password);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

/** On its own, for a password that isn't saved here. */
export function GeneratorDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Password generator</DialogTitle>
          <DialogDescription>Made on this computer. Nothing is saved until you do it.</DialogDescription>
        </DialogHeader>
        <GeneratorPanel startNow />
      </DialogContent>
    </Dialog>
  );
}

function GeneratorPanel({ onUse, startNow }: { onUse?: (password: string) => void; startNow?: boolean }) {
  const { kind, password, passphrase, recent, result, error, generate, keep } = usePasswordGenerator();
  const id = useId();
  useEffect(() => {
    if (startNow) void generate();
  }, [startNow, generate]);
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
      />

      <div className="rounded-2xl bg-well p-3">
        <p
          aria-live="polite"
          className="min-h-10 font-mono text-sm leading-relaxed font-medium break-all select-text"
        >
          {result?.password ?? (error ? "Nothing was made" : "Making one")}
        </p>
        <div className="mt-2 flex items-center justify-between gap-2">
          {bits !== null && <StrengthMeter score={scoreOfBits(bits)} detail={`${bits} bits`} />}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => void generate()}
              aria-label="Make another one"
              title="Make another one"
            >
              <RefreshCw />
            </Button>
            {result && (
              <CopyButton value={result.password} label="password" compact onCopied={() => keep(result.password)} />
            )}
          </div>
        </div>
      </div>
      {error !== null && (
        <p role="alert" className="text-xs text-danger-ink">
          Couldn't make a password: {errorText(error)}
        </p>
      )}

      {kind === "password" ? (
        <div className="space-y-2.5">
          <Slider
            id={`${id}-length`}
            label="Length"
            min={8}
            max={64}
            value={password.length}
            onChange={(length) => void generate({ password: { length } })}
          />
          <div className="grid grid-cols-2 gap-2">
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
          </div>
          <Option
            label="Leave out look-alikes (0, O, l, 1, I)"
            checked={password.excludeAmbiguous}
            onChange={(excludeAmbiguous) => void generate({ password: { excludeAmbiguous } })}
          />
        </div>
      ) : (
        <div className="space-y-2.5">
          <Slider
            id={`${id}-words`}
            label="Words"
            min={4}
            max={10}
            value={passphrase.words}
            onChange={(words) => void generate({ passphrase: { words } })}
          />
          <div className="flex items-center justify-between">
            <Label htmlFor={`${id}-separator`} className="text-xs">
              Between the words
            </Label>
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
          <p className="text-xs text-muted-foreground">
            Easier to type and remember. Good for a master password.
          </p>
        </div>
      )}

      {onUse && result && (
        <Button
          type="button"
          className="w-full"
          onClick={() => {
            keep(result.password);
            onUse(result.password);
          }}
        >
          Use this password
        </Button>
      )}

      {recent.length > 0 && (
        <div className="space-y-1 border-t border-border pt-3">
          <h4 className="text-[11px] font-semibold text-muted-foreground">
            Taken before, kept until you lock the vault or close the app
          </h4>
          <ul className="max-h-32 overflow-y-auto">
            {recent.map(({ value, at }) => (
              <li key={at} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-mono text-xs" title={value}>
                  {value}
                </span>
                <CopyButton value={value} label="earlier password" compact />
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Slider({
  id,
  label,
  min,
  max,
  value,
  onChange,
}: {
  id: string;
  label: string;
  min: number;
  max: number;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <Label htmlFor={id} className="text-xs">
          {label}
        </Label>
        <span className="font-mono text-xs text-muted-foreground">{value}</span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-primary"
      />
    </div>
  );
}

function Option({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-xs">
      <Checkbox checked={checked} disabled={disabled} onCheckedChange={(on) => onChange(on === true)} />
      {label}
    </label>
  );
}
