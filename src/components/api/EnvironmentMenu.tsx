import { ChevronDown, Globe, Settings2, Variable } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useApiStore } from "@/stores/apiStore";
import type { ApiEnvironmentRow } from "@/types/db";
import type { VariableScope } from "./ApiWorkspace";

export const NO_ENVIRONMENTS: ApiEnvironmentRow[] = [];

const DOT_COLORS: Record<string, string> = {
  Production: "bg-danger",
  Staging: "bg-warning",
  Development: "bg-success",
  Local: "bg-primary",
};

export function EnvironmentDot({ name }: { name: string }) {
  return (
    <span
      aria-hidden
      className={cn("size-2 shrink-0 rounded-full", DOT_COLORS[name] ?? "bg-muted-foreground")}
    />
  );
}

/** Radix needs a value for "no environment". */
const NONE = "none";

/** Which variables the requests of a collection use, and where to edit them. */
export function EnvironmentMenu({
  collectionId,
  onEditVariables,
}: {
  collectionId: string;
  onEditVariables: (scope: VariableScope) => void;
}) {
  const environments = useApiStore((s) => s.environments[collectionId] ?? NO_ENVIRONMENTS);
  const setActiveEnvironment = useApiStore((s) => s.setActiveEnvironment);
  const active = environments.find((e) => e.is_active === 1);
  const name = active?.name ?? "No environment";

  const select = async (id: string) => {
    try {
      await setActiveEnvironment(collectionId, id === NONE ? null : id);
    } catch (err) {
      toastError("Couldn't switch the environment", err);
    }
  };

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" aria-label={`Environment: ${name}`}>
          <Globe />
          <span className="max-w-40 truncate">{name}</span>
          <ChevronDown className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-w-72 min-w-52">
        {environments.length > 0 && (
          <>
            <DropdownMenuRadioGroup
              value={active?.id ?? NONE}
              onValueChange={(id) => void select(id)}
            >
              <DropdownMenuRadioItem value={NONE}>No environment</DropdownMenuRadioItem>
              {environments.map((env) => (
                <DropdownMenuRadioItem key={env.id} value={env.id}>
                  <span className="min-w-0 flex-1 truncate">{env.name}</span>
                  <EnvironmentDot name={env.name} />
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem onSelect={() => onEditVariables("environment")}>
          <Settings2 />
          Manage environments
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onEditVariables("collection")}>
          <Variable />
          Collection variables
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
