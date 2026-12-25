import { useState, useEffect, useMemo, type ReactNode } from "react";
import { AlertTriangle, ArrowLeftRight, Equal, Plus, Minus, Eye, EyeOff } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { ErrorState, LoadingState } from "@/components/ui/view-state";
import { useTabActive } from "@/components/layout/TabActive";
import { decryptStored } from "@/lib/credentialSecret";
import * as credentialQueries from "@/db/queries/credentials";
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
  const vars = await credentialQueries.getEnvVarsByCredential(credentialId);
  return Promise.all(
    vars.map(async (v) => ({
      key: v.var_key,
      value: await decryptStored(v.encrypted_value, v.iv),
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

  useEffect(() => {
    if (!open || !leftId || !rightId) return;
    let cancelled = false;
    setEntries(null);
    setError(null);
    Promise.all([loadEnvVars(leftId), loadEnvVars(rightId)]).then(
      ([left, right]) => {
        if (!cancelled) setEntries({ left, right });
      },
      (err) => {
        if (!cancelled) setError(err);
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
    if (value === undefined) return <span className="italic text-muted-foreground/60">Not set</span>;
    if (value === null) return <span className="text-yellow-600">Can't decrypt</span>;
    if (!value) return <span className="italic text-muted-foreground/60">Empty</span>;
    return showValues ? value : "••••••";
  };

  return (
    <Dialog open={open && isActive} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[85vh] max-w-3xl flex-col overflow-hidden sm:max-w-3xl"
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowLeftRight className="h-4 w-4" />
            Compare environment variables
          </DialogTitle>
        </DialogHeader>

        {/* Selectors */}
        <div className="flex items-center gap-3">
          <Select value={leftId ?? ""} onValueChange={setLeftId}>
            <SelectTrigger aria-label="First credential" className="h-8 flex-1 text-xs">
              <SelectValue placeholder="Select left..." />
            </SelectTrigger>
            <SelectContent>
              {envCredentials.map((c) => (
                <SelectItem key={c.id} value={c.id} disabled={c.id === rightId}>
                  {c.name}
                  {c.environment && c.environment !== "none" ? ` (${c.environment})` : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <ArrowLeftRight className="h-4 w-4 text-muted-foreground shrink-0" />
          <Select value={rightId ?? ""} onValueChange={setRightId}>
            <SelectTrigger aria-label="Second credential" className="h-8 flex-1 text-xs">
              <SelectValue placeholder="Select right..." />
            </SelectTrigger>
            <SelectContent>
              {envCredentials.map((c) => (
                <SelectItem key={c.id} value={c.id} disabled={c.id === leftId}>
                  {c.name}
                  {c.environment && c.environment !== "none" ? ` (${c.environment})` : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <button
            type="button"
            aria-label={showValues ? "Hide values" : "Show values"}
            onClick={() => setShowValues((v) => !v)}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-input text-muted-foreground hover:text-foreground transition-colors"
            title={showValues ? "Hide values" : "Show values"}
          >
            {showValues ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          </button>
        </div>

        {/* Stats */}
        {diff.length > 0 && (
          <div className="flex items-center gap-2 text-[11px]">
            <Badge variant="outline" className="gap-1 px-1.5 py-0 text-[10px]">
              <Equal className="h-2.5 w-2.5" />
              {stats.same} same
            </Badge>
            {stats.different > 0 && (
              <Badge variant="outline" className="gap-1 px-1.5 py-0 text-[10px] border-yellow-500/40 text-yellow-600">
                {stats.different} different
              </Badge>
            )}
            {stats.leftOnly > 0 && (
              <Badge variant="outline" className="gap-1 px-1.5 py-0 text-[10px] border-red-500/40 text-red-600">
                <Minus className="h-2.5 w-2.5" />
                {stats.leftOnly} left only
              </Badge>
            )}
            {stats.rightOnly > 0 && (
              <Badge variant="outline" className="gap-1 px-1.5 py-0 text-[10px] border-green-500/40 text-green-600">
                <Plus className="h-2.5 w-2.5" />
                {stats.rightOnly} right only
              </Badge>
            )}
            {stats.unreadable > 0 && (
              <Badge variant="outline" className="gap-1 px-1.5 py-0 text-[10px] border-yellow-500/40 text-yellow-600">
                <AlertTriangle className="h-2.5 w-2.5" />
                {stats.unreadable} can't compare
              </Badge>
            )}
          </div>
        )}

        {/* Diff table */}
        <div className="flex-1 overflow-auto rounded-lg border border-border/60">
          {error !== null ? (
            <ErrorState
              title="Couldn't load the variables"
              error={error}
              onRetry={() => setAttempt((n) => n + 1)}
            />
          ) : !leftId || !rightId ? (
            <p className="py-12 text-center text-sm text-muted-foreground">
              Add another set of variables to compare
            </p>
          ) : !entries ? (
            <LoadingState label="Decrypting..." />
          ) : diff.length === 0 ? (
            <p className="py-12 text-center text-sm text-muted-foreground">
              Both credentials have no variables
            </p>
          ) : (
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border/40 bg-muted/30">
                  <th className="px-3 py-2 text-left font-medium text-muted-foreground w-[30%]">Key</th>
                  <th className="px-3 py-2 text-left font-medium text-muted-foreground w-[35%]">
                    {leftCred?.name ?? "Left"}
                  </th>
                  <th className="px-3 py-2 text-left font-medium text-muted-foreground w-[35%]">
                    {rightCred?.name ?? "Right"}
                  </th>
                </tr>
              </thead>
              <tbody>
                {diff.map((row) => (
                  <tr
                    key={row.key}
                    className={cn(
                      "border-b border-border/20",
                      (row.status === "different" || row.status === "unreadable") &&
                        "bg-yellow-500/5",
                      row.status === "left-only" && "bg-red-500/5",
                      row.status === "right-only" && "bg-green-500/5",
                    )}
                  >
                    <td className="px-3 py-1.5 font-mono font-semibold text-primary">
                      {row.key}
                    </td>
                    <td className="break-all px-3 py-1.5 font-mono text-muted-foreground">
                      {cell(row.left)}
                    </td>
                    <td className="break-all px-3 py-1.5 font-mono text-muted-foreground">
                      {cell(row.right)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
