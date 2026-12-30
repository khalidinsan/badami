import { Braces, ChevronDown, Globe, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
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

/** The dot in the place of an icon */
const MenuDot = ({ name }: { name: string }) => (
  <span className="grid size-4 shrink-0 place-items-center">
    <EnvironmentDot name={name} />
  </span>
);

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

  const select = async (id: string | null) => {
    try {
      await setActiveEnvironment(collectionId, id);
    } catch (err) {
      toastError("Couldn't switch the environment", err);
    }
  };

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" aria-label={`Environment: ${name}`}>
          <Globe />
          <span key={name} className="motion-page max-w-40 truncate">
            {name}
          </span>
          <ChevronDown className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="min-w-52"
        menu={{
          groups: [
            {
              label: "Environment",
              items: [
                environments.length > 0 && {
                  label: "No environment",
                  icon: <MenuDot name="" />,
                  checked: !active,
                  onSelect: () => void select(null),
                },
                ...environments.map((env) => ({
                  label: env.name,
                  icon: <MenuDot name={env.name} />,
                  checked: env === active,
                  onSelect: () => void select(env.id),
                })),
              ],
            },
            {
              items: [
                {
                  label: "Manage environments",
                  icon: SlidersHorizontal,
                  onSelect: () => onEditVariables("environment"),
                },
                { label: "Collection variables", icon: Braces, onSelect: () => onEditVariables("collection") },
              ],
            },
          ],
        }}
      />
    </DropdownMenu>
  );
}
