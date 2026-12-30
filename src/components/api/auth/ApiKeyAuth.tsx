import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import type { ApiKeyAuthConfig } from "@/types/api";
import { LinkableInput } from "./LinkableInput";

interface ApiKeyAuthProps {
  config: ApiKeyAuthConfig;
  onChange: (config: ApiKeyAuthConfig) => void;
}

export function ApiKeyAuth({ config, onChange }: ApiKeyAuthProps) {
  return (
    <div className="space-y-3">
      <Field label="Key">
        {(control) => (
          <Input
            {...control}
            value={config.key}
            onChange={(e) => onChange({ ...config, key: e.target.value })}
            placeholder="X-API-Key"
            spellCheck={false}
            autoComplete="off"
            className="font-mono text-[13px]"
          />
        )}
      </Field>
      <LinkableInput
        label="Value"
        value={config.value}
        onChange={(value) => onChange({ ...config, value })}
        placeholder="Value or {{variable}}"
      />
      <div>
        <p className="mb-1.5 text-xs font-medium text-ink-2">Add to</p>
        <Segmented
          label="Add to"
          value={config.add_to}
          onChange={(add_to) => onChange({ ...config, add_to })}
          options={[
            { value: "header", label: "Header" },
            { value: "query", label: "Query parameter" },
          ]}
          className="bg-well shadow-none"
        />
      </div>
    </div>
  );
}
