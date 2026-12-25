import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ApiKeyAuthConfig } from "@/types/api";
import { LinkableInput } from "./LinkableInput";

interface ApiKeyAuthProps {
  config: ApiKeyAuthConfig;
  onChange: (config: ApiKeyAuthConfig) => void;
}

export function ApiKeyAuth({ config, onChange }: ApiKeyAuthProps) {
  const id = useId();
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-key`} className="text-xs">
          Key
        </Label>
        <Input
          id={`${id}-key`}
          value={config.key}
          onChange={(e) => onChange({ ...config, key: e.target.value })}
          placeholder="X-API-Key"
          className="h-8 text-xs"
        />
      </div>

      <LinkableInput
        label="Value"
        value={config.value}
        onChange={(value) => onChange({ ...config, value })}
        placeholder="API key value or {{VARIABLE}}"
      />

      <div className="space-y-1.5">
        <Label htmlFor={`${id}-add-to`} className="text-xs">
          Add to
        </Label>
        <Select
          value={config.add_to}
          onValueChange={(v) => onChange({ ...config, add_to: v as "header" | "query" })}
        >
          <SelectTrigger id={`${id}-add-to`} className="h-8 w-36 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="header">Header</SelectItem>
            <SelectItem value="query">Query Param</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}
