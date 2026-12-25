import { useState } from "react";
import {
  Dices,
  RefreshCw,
  ShieldCheck,
  Shield,
  ShieldAlert,
  ShieldX,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Separator } from "@/components/ui/separator";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { usePasswordGenerator, type PasswordOptions } from "@/hooks/usePasswordGenerator";
import { copyText } from "@/lib/credentialSecret";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { CopyButton } from "./CopyButton";

interface PasswordGeneratorProps {
  onUsePassword: (password: string) => void;
}

const CHARACTER_TYPES: { key: keyof PasswordOptions; label: string }[] = [
  { key: "uppercase", label: "Uppercase (A-Z)" },
  { key: "lowercase", label: "Lowercase (a-z)" },
  { key: "numbers", label: "Numbers (0-9)" },
  { key: "symbols", label: "Symbols (!@#)" },
];

const STRENGTH_MAP: Record<
  string,
  { icon: typeof ShieldCheck; color: string; bg: string }
> = {
  "Very Strong": { icon: ShieldCheck, color: "text-green-500", bg: "bg-green-500" },
  Strong: { icon: Shield, color: "text-blue-500", bg: "bg-blue-500" },
  Medium: { icon: ShieldAlert, color: "text-yellow-500", bg: "bg-yellow-500" },
  Weak: { icon: ShieldX, color: "text-red-500", bg: "bg-red-500" },
};

export function PasswordGenerator({ onUsePassword }: PasswordGeneratorProps) {
  const { options, result, error, generate } = usePasswordGenerator();
  const [open, setOpen] = useState(false);
  const enabledTypes = CHARACTER_TYPES.filter(({ key }) => options[key]).length;

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) generate();
  };

  const strength = result ? STRENGTH_MAP[result.strength] : null;

  // Strength bar segments
  const strengthLevel =
    result?.strength === "Very Strong"
      ? 4
      : result?.strength === "Strong"
        ? 3
        : result?.strength === "Medium"
          ? 2
          : result
            ? 1
            : 0;

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="h-7 gap-1.5 text-xs"
        >
          <Dices className="h-3 w-3" />
          Generate
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-4">
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <Dices className="h-4 w-4 text-primary" />
            <h3 className="text-sm font-semibold">Password Generator</h3>
          </div>

          {/* Generated password */}
          <div className="rounded-lg border border-border/60 bg-muted/30 p-3">
            <p className="break-all font-mono text-sm font-medium leading-relaxed">
              {result?.password ?? (error ? "No password" : "...")}
            </p>
            <div className="mt-2 flex items-center justify-between">
              {/* Strength */}
              <div className="flex items-center gap-2">
                <div className="flex gap-0.5">
                  {[1, 2, 3, 4].map((i) => (
                    <div
                      key={i}
                      className={cn(
                        "h-1 w-5 rounded-full transition-colors",
                        i <= strengthLevel
                          ? strength?.bg ?? "bg-muted"
                          : "bg-muted",
                      )}
                    />
                  ))}
                </div>
                <span className={cn("text-[11px] font-medium", strength?.color)}>
                  {result?.strength ?? "—"}
                </span>
              </div>

              {/* Buttons */}
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => generate()}
                  aria-label="Generate another password"
                  title="Generate another password"
                  className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:text-foreground"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
                {result && <CopyButton onCopy={() => copyText(result.password)} label="password" />}
              </div>
            </div>
          </div>
          {error !== null && (
            <p role="alert" className="text-xs text-destructive">
              Couldn't generate a password: {errorText(error)}
            </p>
          )}

          <Separator />

          {/* Options */}
          <div className="space-y-2.5">
            {/* Length slider */}
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <Label htmlFor="password-length" className="text-xs">Length</Label>
                <span className="text-xs font-mono text-muted-foreground">
                  {options.length}
                </span>
              </div>
              <input
                id="password-length"
                type="range"
                min={4}
                max={128}
                value={options.length}
                onChange={(e) => generate({ length: parseInt(e.target.value) })}
                className="w-full accent-primary"
              />
            </div>

            {/* Char type checkboxes */}
            <div className="grid grid-cols-2 gap-2">
              {CHARACTER_TYPES.map(({ key, label }) => (
                <label
                  key={key}
                  className="flex items-center gap-2 cursor-pointer"
                >
                  <Checkbox
                    checked={options[key] === true}
                    // At least one type has to stay on
                    disabled={options[key] === true && enabledTypes === 1}
                    onCheckedChange={(checked) => generate({ [key]: !!checked })}
                  />
                  <span className="text-xs">{label}</span>
                </label>
              ))}
            </div>

            <label className="flex items-center gap-2 cursor-pointer">
              <Checkbox
                checked={options.excludeAmbiguous}
                onCheckedChange={(checked) => generate({ excludeAmbiguous: !!checked })}
              />
              <span className="text-xs">Exclude ambiguous (0, O, l, 1, I)</span>
            </label>
          </div>

          {/* Use button */}
          {result && (
            <>
              <Separator />
              <Button
                size="sm"
                className="w-full text-xs"
                onClick={() => {
                  onUsePassword(result.password);
                  setOpen(false);
                }}
              >
                Use this password
              </Button>
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
