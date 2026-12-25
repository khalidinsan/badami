import type { LucideIcon } from "lucide-react";
import { Label } from "@/components/ui/label";

export function SettingsSection({ title, icon: Icon, children }: { title: string; icon: LucideIcon; children: React.ReactNode }) {
  return (
    <div>
      <h2 className="mb-4 flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted-foreground">
        <Icon className="h-4 w-4" />
        {title}
      </h2>
      <div className="space-y-4 rounded-xl border border-border/60 bg-card p-4">
        {children}
      </div>
    </div>
  );
}

export function SettingsRow({ label, desc, htmlFor, children }: { label: string; desc?: string; htmlFor?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <Label htmlFor={htmlFor} className="text-sm">{label}</Label>
        {desc && <p className="text-xs text-muted-foreground">{desc}</p>}
      </div>
      {children}
    </div>
  );
}
