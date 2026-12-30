import { KeyValueTable } from "../KeyValueTable";
import type { KeyValueEntry } from "@/types/api";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ArrowDownLeft, ChevronDown, Clock, FileText, IdCard, Lock } from "lucide-react";

const PRESET_HEADERS: { key: string; value: string; icon: typeof Lock }[] = [
  { key: "Content-Type", value: "application/json", icon: FileText },
  { key: "Content-Type", value: "application/x-www-form-urlencoded", icon: FileText },
  { key: "Accept", value: "application/json", icon: ArrowDownLeft },
  { key: "Accept", value: "*/*", icon: ArrowDownLeft },
  { key: "Authorization", value: "Bearer ", icon: Lock },
  { key: "Cache-Control", value: "no-cache", icon: Clock },
  { key: "User-Agent", value: "Badami/1.0", icon: IdCard },
];

interface HeadersTabProps {
  headers: KeyValueEntry[];
  onChange: (headers: KeyValueEntry[]) => void;
}

export function HeadersTab({ headers, onChange }: HeadersTabProps) {
  const addPreset = (preset: { key: string; value: string }) => {
    onChange([...headers, { key: preset.key, value: preset.value, enabled: true }]);
  };

  return (
    <KeyValueTable
      items={headers}
      onChange={onChange}
      keyPlaceholder="Header"
      extraAction={
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm">
              Common headers
              <ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            menu={{
              groups: [
                {
                  label: "Add a header",
                  items: PRESET_HEADERS.map((preset) => ({
                    label: preset.key,
                    sub: preset.value,
                    icon: preset.icon,
                    onSelect: () => addPreset(preset),
                  })),
                },
              ],
            }}
          />
        </DropdownMenu>
      }
    />
  );
}
