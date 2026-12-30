import type { ComponentType } from "react";
import { CheckSquare2, Database, FileText, Globe, KeyRound, Laptop, Server } from "lucide-react";
import { isMacOS } from "@/lib/platform";
import type { ProjectSection } from "@/stores/projectViewStore";

export const PROJECT_SECTIONS: {
  value: ProjectSection;
  label: string;
  icon: ComponentType<{ className?: string }>;
}[] = [
  { value: "content", label: "Content", icon: FileText },
  { value: "tasks", label: "Tasks", icon: CheckSquare2 },
  { value: "servers", label: "Servers", icon: Server },
  { value: "database", label: "Databases", icon: Database },
  { value: "api", label: "API", icon: Globe },
  { value: "credentials", label: "Credentials", icon: KeyRound },
  ...(isMacOS() ? [{ value: "local-sites" as const, label: "Local sites", icon: Laptop }] : []),
];
