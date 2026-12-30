import { Database } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/** The databases of a server, or the schemas of PostgreSQL. */
export function DatabaseSelect({
  kind,
  names,
  value,
  onChange,
  label,
  className,
}: {
  kind: string;
  names: string[];
  value: string | undefined;
  onChange: (name: string) => void;
  /** For screen readers */
  label: string;
  className?: string;
}) {
  return (
    <Select value={value ?? ""} onValueChange={onChange}>
      <SelectTrigger size="sm" className={className} aria-label={label}>
        <Database className="text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-left">
          <SelectValue placeholder={`Choose a ${kind}`} />
        </span>
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          <SelectLabel>{kind === "schema" ? "Schemas" : "Databases"}</SelectLabel>
          {names.map((name) => (
            <SelectItem key={name} value={name} icon={Database}>
              {name}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
