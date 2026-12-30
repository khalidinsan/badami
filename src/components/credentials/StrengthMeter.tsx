import { Shield, ShieldAlert, ShieldCheck, ShieldX } from "lucide-react";
import type { PasswordStrength } from "@/lib/credentialSecret";
import { cn } from "@/lib/utils";

const LEVELS = [
  { name: "Very weak", icon: ShieldX, text: "text-danger-ink", bar: "bg-danger" },
  { name: "Weak", icon: ShieldX, text: "text-danger-ink", bar: "bg-danger" },
  { name: "Not strong", icon: ShieldAlert, text: "text-warning-ink", bar: "bg-warning" },
  { name: "Strong", icon: Shield, text: "text-blue-ink", bar: "bg-primary" },
  { name: "Very strong", icon: ShieldCheck, text: "text-success-ink", bar: "bg-success" },
];

/** A password that was made at random is as strong as its bits. */
export const scoreOfBits = (bits: number) => (bits >= 80 ? 4 : bits >= 60 ? 3 : bits >= 40 ? 2 : bits >= 25 ? 1 : 0);

export function StrengthMeter({ score, detail }: Pick<PasswordStrength, "score"> & { detail?: string }) {
  const level = LEVELS[Math.min(Math.max(Math.round(score), 0), 4)];
  const Icon = level.icon;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <span className="flex gap-0.5" aria-hidden>
        {[1, 2, 3, 4].map((step) => (
          <span
            key={step}
            className={cn("h-1 w-5 rounded-full", step <= Math.max(score, 1) ? level.bar : "bg-track")}
          />
        ))}
      </span>
      <span className={cn("inline-flex items-center gap-1 font-semibold", level.text)}>
        <Icon className="size-3.5" />
        {level.name}
      </span>
      {detail && <span className="text-muted-foreground">{detail}</span>}
    </span>
  );
}
