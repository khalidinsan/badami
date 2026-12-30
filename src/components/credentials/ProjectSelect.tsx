import { Folder, Minus } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { ProjectRow } from "@/types/db";

export const NO_PROJECT = "none";

export function ProjectSelect({
  id,
  projects,
  value,
  onChange,
}: {
  id: string;
  projects: ProjectRow[];
  /** Project id or `NO_PROJECT` */
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NO_PROJECT} icon={Minus}>No project</SelectItem>
        {/* The list can still load, and leaves out archived projects */}
        {value !== NO_PROJECT && !projects.some((p) => p.id === value) && (
          <SelectItem value={value} icon={Folder}>Current project</SelectItem>
        )}
        {projects.map((p) => (
          <SelectItem key={p.id} value={p.id} icon={Folder}>
            {p.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
