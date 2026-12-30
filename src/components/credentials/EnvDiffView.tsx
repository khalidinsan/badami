import { useState, useEffect, useMemo, type ReactNode } from "react";
import { ArrowLeftRight, Eye, EyeOff } from "lucide-react";
import { Dialog, DialogBody, DialogContent, DialogFoot, DialogHead } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import { useTabActive } from "@/components/layout/TabActive";
import { decryptStored } from "@/lib/credentialSecret";
import { readCredential } from "@/lib/vaultItems";
import { ENVIRONMENT_LABELS, type CredentialEnvironment } from "@/types/credential";
import type { CredentialRow } from "@/types/db";

interface EnvDiffViewProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  envCredentials: CredentialRow[];
}

interface EnvEntry {
  key: string;
  /** Null when the value can't be decrypted */
  value: string | null;
}

type Status = "same" | "different" | "left-only" | "right-only" | "unreadable";

async function loadEnvVars(credentialId: string): Promise<EnvEntry[]> {
  const vars = (await readCredential(credentialId))?.envVars ?? [];
  return Promise.all(
    vars.map(async (v) => ({
      key: v.var_key,
      value: await decryptStored(v.secret),
    })),
  );
}

export function EnvDiffView({
  open,
  onOpenChange,
  envCredentials,
}: EnvDiffViewProps) {
  const { isActive } = useTabActive();
  const [chosenLeft, setLeftId] = useState("");
  const [chosenRight, setRightId] = useState("");
  const [entries, setEntries] = useState<{ left: EnvEntry[]; right: EnvEntry[] } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [showValues, setShowValues] = useState(false);

  // Start with the first two, also when a chosen one was deleted
  const leftCred =
    envCredentials.find((c) => c.id === chosenLeft) ??
    envCredentials.find((c) => c.id !== chosenRight);
  const rightCred =
    envCredentials.find((c) => c.id === chosenRight && c.id !== leftCred?.id) ??
    envCredentials.find((c) => c.id !== leftCred?.id);
  const leftId = leftCred?.id;
  const rightId = rightCred?.id;

  // Closed, it holds no values
  useEffect(() => {
    if (open) return;
    setEntries(null);
    setShowValues(false);
  }, [open]);

  useEffect(() => {
    if (!open || !leftId || !rightId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all([loadEnvVars(leftId), loadEnvVars(rightId)]).then(
      ([left, right]) => {
        if (cancelled) return;
        setEntries({ left, right });
        setLoading(false);
      },
      (err) => {
        if (cancelled) return;
        setEntries(null);
        setError(err);
        setLoading(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [open, leftId, rightId, attempt]);

  const diff = useMemo(() => {
    const left = new Map(entries?.left.map((e) => [e.key, e.value]));
    const right = new Map(entries?.right.map((e) => [e.key, e.value]));
    const statusOf = (key: string): Status => {
      if (!right.has(key)) return "left-only";
      if (!left.has(key)) return "right-only";
      if (left.get(key) === null || right.get(key) === null) return "unreadable";
      return left.get(key) === right.get(key) ? "same" : "different";
    };
    return [...new Set([...left.keys(), ...right.keys()])].sort().map((key) => ({
      key,
      left: left.get(key),
      right: right.get(key),
      status: statusOf(key),
    }));
  }, [entries]);

  const count = (status: Status) => diff.filter((row) => row.status === status).length;
  const stats = {
    same: count("same"),
    different: count("different"),
    leftOnly: count("left-only"),
    rightOnly: count("right-only"),
    unreadable: count("unreadable"),
  };

  /** `undefined` when the variable is missing on this side */
  const cell = (value: string | null | undefined): ReactNode => {
    if (value === undefined) return <span className="font-sans text-muted-foreground">Not set</span>;
    if (value === null) return <span className="font-sans text-warning-ink">Can't decrypt</span>;
    if (!value) return <span className="font-sans text-muted-foreground">Empty</span>;
    return showValues ? value : "••••••";
  };

  const picker = (label: string, value: string | undefined, onChange: (id: string) => void, other: string | undefined) => (
    <Field label={label} className="flex-1">
      {(c) => (
        <Select value={value ?? ""} onValueChange={onChange}>
          <SelectTrigger {...c} className="w-full">
            <SelectValue placeholder="Choose a set" />
          </SelectTrigger>
          <SelectContent>
            {envCredentials.map((e) => (
              <SelectItem key={e.id} value={e.id} disabled={e.id === other}>
                {e.name}
                {e.environment && e.environment !== "none"
                  ? ` (${ENVIRONMENT_LABELS[e.environment as CredentialEnvironment]})`
                  : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </Field>
  );

  return (
    <Dialog open={open && isActive} onOpenChange={onOpenChange}>
      <DialogContent size="xl">
        <DialogHead
          lead={ArrowLeftRight}
          title="Compare .env sets"
          description="Values stay hidden until you show them."
        />
        <DialogBody className="space-y-3.5">
          <div className="flex flex-wrap gap-3.5">
            {picker("First", leftId, setLeftId, rightId)}
            {picker("Second", rightId, setRightId, leftId)}
          </div>

          {diff.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="secondary">{stats.same} same</Badge>
              {stats.different > 0 && <Badge variant="warning">{stats.different} different</Badge>}
              {stats.leftOnly > 0 && <Badge variant="destructive">{stats.leftOnly} only first</Badge>}
              {stats.rightOnly > 0 && <Badge variant="success">{stats.rightOnly} only second</Badge>}
              {stats.unreadable > 0 && <Badge variant="warning">{stats.unreadable} can't compare</Badge>}
              <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={() => setShowValues((v) => !v)}>
                {showValues ? <EyeOff /> : <Eye />}
                {showValues ? "Hide values" : "Show values"}
              </Button>
            </div>
          )}

          <div className="overflow-hidden rounded-2xl bg-well">
            {error !== null ? (
              <ErrorState
                title="Couldn't load the variables"
                error={error}
                onRetry={() => setAttempt((n) => n + 1)}
                compact
              />
            ) : !leftId || !rightId ? (
              <EmptyState compact icon={ArrowLeftRight} title="Add another set of variables to compare" />
            ) : !entries ? (
              <LoadingState label="Decrypting" compact />
            ) : diff.length === 0 ? (
              <EmptyState compact icon={ArrowLeftRight} title="Neither one has variables" />
            ) : (
              // The table stays until the new set is there
              <table
                className={cn("w-full table-fixed text-[13px] transition-opacity duration-150", loading && "opacity-50")}
              >
                <thead>
                  <tr className="text-left text-xs text-muted-foreground *:px-3.5 *:pt-2.5 *:pb-1 *:font-medium">
                    <th>Name</th>
                    <th>First</th>
                    <th>Second</th>
                  </tr>
                </thead>
                <tbody>
                  {diff.map((row) => (
                    <tr
                      key={row.key}
                      className={cn(
                        "*:px-3.5 *:py-2 *:align-top *:font-mono *:break-all",
                        (row.status === "different" || row.status === "unreadable") && "bg-warning-soft",
                        row.status === "left-only" && "bg-danger-soft",
                        row.status === "right-only" && "bg-success-soft",
                      )}
                    >
                      <td className="font-semibold">{row.key}</td>
                      <td className="text-ink-2">{cell(row.left)}</td>
                      <td className="text-ink-2">{cell(row.right)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </DialogBody>
        <DialogFoot>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFoot>
      </DialogContent>
    </Dialog>
  );
}
