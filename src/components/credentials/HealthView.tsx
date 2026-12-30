import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AnimatePresence } from "framer-motion";
import {
  Check,
  ExternalLink,
  FileUp,
  Globe,
  Plus,
  ShieldCheck,
  ShieldQuestion,
  TriangleAlert,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ListRow, RollingNumber } from "@/components/ui/motion";
import { Plate } from "@/components/ui/plate";
import { Tip } from "@/components/ui/tooltip";
import {
  EmptyState,
  ErrorState,
  LoadingState,
} from "@/components/ui/view-state";
import { confirmAction } from "@/lib/confirm";
import { errorText } from "@/lib/errors";
import { openWebsite, websiteUrl } from "@/lib/openWebsite";
import { cn } from "@/lib/utils";
import { useCredentialStore } from "@/stores/credentialStore";
import type { CredentialType } from "@/types/credential";
import type { CredentialRow } from "@/types/db";
import type { CredentialViews } from "./CredentialShell";
import { TYPE_META } from "./credentialMeta";
import { FixPasswordDialog } from "./FixPasswordDialog";
import { itemName, OLD_DAYS } from "./itemFilter";
import { useVaultHealth, type HealthItem } from "./useVaultHealth";

/** How often each password is in a leak, by item id. Null until the user asked. */
export type Breaches = Record<string, number> | null;

const KINDS = {
  leaked: {
    label: "Leaked",
    badge: "destructive",
    text: "Found in a public leak",
  },
  reused: {
    label: "Reused",
    badge: "warning",
    text: "The same in several places",
  },
  weak: { label: "Weak", badge: "warning", text: "Easy to guess" },
  insecure: {
    label: "Insecure address",
    badge: "warning",
    text: "Opens without encryption",
  },
  old: {
    label: "Old",
    badge: "secondary",
    text: "Not changed for a year or more",
  },
} as const;
type Kind = keyof typeof KINDS;

/** Long enough to see that it worked */
const FIXED_MS = 900;

interface Finding {
  item: CredentialRow;
  health: HealthItem;
  kinds: Kind[];
}

const kindsOf = (h: HealthItem, breaches: Breaches): Kind[] =>
  (
    [
      ["leaked", (breaches?.[h.id] ?? 0) > 0],
      ["reused", h.reusedWith.length > 0],
      ["weak", h.weak],
      ["insecure", h.insecureUrl],
      ["old", h.oldDays >= OLD_DAYS],
    ] as [Kind, boolean][]
  ).flatMap(([kind, found]) => (found ? [kind] : []));

export function HealthView({
  views,
  breaches,
  onBreaches,
  onImport,
  onShowItem,
}: {
  views: CredentialViews;
  breaches: Breaches;
  onBreaches: (breaches: Breaches) => void;
  onImport: () => void;
  /** Leave this page for the item */
  onShowItem: (id: string) => void;
}) {
  const credentials = useCredentialStore((s) => s.credentials);
  const { health, error, retry } = useVaultHealth(true);
  const [only, setOnly] = useState<Kind | null>(null);
  const [fixing, setFixing] = useState<{
    finding: Finding;
    index: number;
  } | null>(null);
  const [checking, setChecking] = useState(false);
  const [failure, setFailure] = useState("");
  /** Just changed: its row turns green in its place, and then leaves */
  const [fixed, setFixed] = useState<{
    finding: Finding;
    index: number;
  } | null>(null);
  useEffect(() => {
    if (!fixed) return;
    const timer = setTimeout(() => setFixed(null), FIXED_MS);
    return () => clearTimeout(timer);
  }, [fixed]);

  if (!health) {
    return error !== null ? (
      <ErrorState
        title="Couldn't check your passwords"
        error={error}
        onRetry={retry}
        className="h-full"
      />
    ) : (
      <LoadingState
        label="Checking your passwords on this computer"
        className="h-full"
      />
    );
  }

  const byId = new Map(credentials.map((c) => [c.id, c]));
  const order = Object.keys(KINDS) as Kind[];
  const findings: Finding[] = [...health.values()]
    .flatMap((h) => {
      const item = byId.get(h.id);
      const kinds = kindsOf(h, breaches);
      return item && kinds.length > 0 ? [{ item, health: h, kinds }] : [];
    })
    .sort(
      (a, b) =>
        order.indexOf(a.kinds[0]) - order.indexOf(b.kinds[0]) ||
        b.kinds.length - a.kinds.length ||
        a.item.name.localeCompare(b.item.name),
    );
  const count = (kind: Kind) =>
    findings.filter((f) => f.kinds.includes(kind)).length;
  const shown = only
    ? findings.filter((f) => f.kinds.includes(only))
    : findings;
  const rows = fixed
    ? shown.filter((f) => f.item.id !== fixed.finding.item.id)
    : shown;
  if (fixed) rows.splice(fixed.index, 0, fixed.finding);
  const names = (ids: string[]) => {
    const found = ids.flatMap((id) =>
      byId.has(id) ? [itemName(byId.get(id)!)] : [],
    );
    return (
      found.slice(0, 3).join(", ") +
      (found.length > 3 ? ` and ${found.length - 3} more` : "")
    );
  };

  const checkLeaks = async () => {
    const confirmed = await confirmAction({
      title: "Check your passwords for leaks?",
      description:
        "Badami asks the site Have I Been Pwned, which sees your internet address and how many you check. Only 5 of 40 characters of a fingerprint are sent. Passwords, names, and addresses stay here.",
      icon: ShieldQuestion,
      confirmLabel: "Check for leaks",
      cancelLabel: "Not now",
    });
    if (!confirmed) return;
    setChecking(true);
    setFailure("");
    try {
      const found = await invoke<Record<string, number>>("vault_breach_check", {
        ids: [...health.keys()],
      });
      onBreaches(found);
    } catch (err) {
      setFailure(errorText(err));
    } finally {
      setChecking(false);
    }
  };

  const leaked =
    breaches && Object.values(breaches).filter((n) => n > 0).length;

  return (
    <div className="h-full overflow-y-auto px-6 pb-24">
      <div className="mx-auto max-w-4xl space-y-4">
        <div
          role="group"
          aria-label="Kinds of problems"
          className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5"
        >
          {order.map((kind) => {
            const unknown = kind === "leaked" && !breaches;
            const number = count(kind);
            return (
              <button
                key={kind}
                type="button"
                aria-pressed={only === kind}
                disabled={unknown || (number === 0 && only !== kind)}
                onClick={() => setOnly(only === kind ? null : kind)}
                className={cn(
                  "surface-card press-row flex flex-col items-start p-3.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                  only === kind && "bg-blue-soft",
                )}
              >
                <span
                  className={cn(
                    "block font-display text-2xl leading-8 font-bold tabular-nums",
                    unknown
                      ? "text-muted-foreground"
                      : number > 0 &&
                          {
                            destructive: "text-danger-ink",
                            warning: "text-warning-ink",
                            secondary: "",
                          }[KINDS[kind].badge],
                  )}
                >
                  {unknown ? "?" : <RollingNumber value={number} />}
                </span>
                <span className="block text-[13px] font-semibold">
                  {KINDS[kind].label}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {unknown ? "Not checked yet" : KINDS[kind].text}
                </span>
              </button>
            );
          })}
        </div>

        <div className="surface-card flex flex-wrap items-center gap-3 p-3.5">
          <ShieldQuestion className="size-5 shrink-0 text-blue-ink" />
          <p className="min-w-52 flex-1 text-[13px] text-ink-2">
            All of this is checked on this computer. For leaks Badami asks a
            website, and only sends 5 characters of a fingerprint of each
            password.
          </p>
          <p role="status" className="text-xs font-medium">
            {checking ? null : failure ? (
              <span className="flex items-center gap-1.5 text-danger-ink">
                <TriangleAlert className="size-3.5 shrink-0" />
                Couldn't check. {failure}
              </span>
            ) : leaked === null ? null : leaked === 0 ? (
              <span className="flex items-center gap-1.5 text-success-ink">
                <Check className="motion-mark size-3.5 shrink-0" />
                None is in a known leak
              </span>
            ) : (
              <span className="flex items-center gap-1.5 text-danger-ink">
                <TriangleAlert className="motion-mark size-3.5 shrink-0" />
                {leaked === 1 ? "1 is" : `${leaked} are`} in a known leak
              </span>
            )}
          </p>
          <Button
            variant="secondary"
            size="sm"
            loading={checking}
            onClick={() => void checkLeaks()}
          >
            {checking
              ? "Checking for leaks"
              : failure
                ? "Try again"
                : breaches
                  ? "Check again"
                  : "Check for leaks"}
          </Button>
        </div>

        {health.size === 0 ? (
          <EmptyState
            icon={ShieldQuestion}
            title="No passwords to check yet"
            description="Add a login, or bring your passwords."
            action={
              <div className="flex gap-2">
                <Button size="sm" onClick={views.add}>
                  <Plus />
                  Add item
                </Button>
                <Button size="sm" variant="secondary" onClick={onImport}>
                  <FileUp />
                  Import
                </Button>
              </div>
            }
          />
        ) : findings.length === 0 && !fixed ? (
          <EmptyState
            art="alldone"
            title={`All ${health.size} passwords look good`}
            description="None is weak, reused, old, or at an address without encryption."
          />
        ) : (
          <section aria-label="What to fix" className="surface-card p-2">
            <h2 className="flex items-baseline gap-2 px-2.5 pt-2 pb-1.5 font-display text-[17px] font-semibold">
              {only ? KINDS[only].label : "What to fix"}
              <span className="text-xs font-normal text-muted-foreground tabular-nums">
                {shown.length} of {health.size} passwords
              </span>
              {only && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="ml-auto"
                  onClick={() => setOnly(null)}
                >
                  Show all
                </Button>
              )}
            </h2>
            <ul>
              <AnimatePresence initial={false}>
                {rows.map(({ item, health: h, kinds }, index) => {
                  if (fixed?.finding.item.id === item.id) {
                    return (
                      <ListRow key={item.id}>
                        <li className="flex items-center gap-3 rounded-xl px-2.5 py-2">
                          <Plate
                            key="fixed"
                            icon={Check}
                            tone="success"
                            className="motion-mark size-9"
                          />
                          <div className="min-w-40 flex-1">
                            <p className="truncate text-sm font-medium">
                              {itemName(item)}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              Fixed just now
                            </p>
                          </div>
                          <Badge variant="success">
                            <ShieldCheck />
                            Changed
                          </Badge>
                        </li>
                      </ListRow>
                    );
                  }
                  const Icon = TYPE_META[item.type as CredentialType].icon;
                  const website = item.urls.find((u) => websiteUrl(u.url))?.url;
                  const onlyAddress =
                    kinds.length === 1 && kinds[0] === "insecure";
                  return (
                    <ListRow key={item.id}>
                      <li className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl px-2.5 py-2 hover:bg-well">
                        <Plate icon={Icon} className="size-9" />
                        <div className="min-w-40 flex-1">
                          <button
                            type="button"
                            onClick={() => onShowItem(item.id)}
                            className="max-w-full truncate rounded text-left text-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            {itemName(item)}
                          </button>
                          <p className="truncate text-xs text-muted-foreground">
                            {[
                              item.username,
                              h.reusedWith.length > 0 &&
                                `same as ${names(h.reusedWith)}`,
                              kinds.includes("old") &&
                                `${Math.floor(h.oldDays / 365)} ${h.oldDays < 730 ? "year" : "years"} old`,
                              kinds.includes("leaked") &&
                                `seen ${breaches![h.id].toLocaleString("en")} times in leaks`,
                            ]
                              .filter(Boolean)
                              .join(", ")}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {kinds.map((kind) => (
                            <Badge key={kind} variant={KINDS[kind].badge}>
                              {KINDS[kind].label}
                            </Badge>
                          ))}
                        </div>
                        <div className="ml-auto flex items-center gap-1">
                          {website && (
                            <Tip label="Open website">
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={`Open the website of ${itemName(item)}`}
                                onClick={() => void openWebsite(website)}
                              >
                                <ExternalLink />
                              </Button>
                            </Tip>
                          )}
                          {kinds.includes("insecure") && (
                            <Button
                              variant={onlyAddress ? "secondary" : "ghost"}
                              size="sm"
                              onClick={() => views.edit(item)}
                            >
                              <Globe />
                              Edit address
                            </Button>
                          )}
                          {!onlyAddress && (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() =>
                                setFixing({
                                  finding: { item, health: h, kinds },
                                  index,
                                })
                              }
                            >
                              Change password
                            </Button>
                          )}
                        </div>
                      </li>
                    </ListRow>
                  );
                })}
              </AnimatePresence>
            </ul>
          </section>
        )}
      </div>
      {fixing && (
        <FixPasswordDialog
          credential={fixing.finding.item}
          onClose={() => setFixing(null)}
          onSaved={() => {
            setFixed(fixing);
            if (!breaches) return;
            // What the site said was about the old password
            const { [fixing.finding.item.id]: _, ...rest } = breaches;
            onBreaches(rest);
          }}
        />
      )}
    </div>
  );
}
