import type { BearerAuthConfig } from "@/types/api";
import { LinkableInput } from "./LinkableInput";

interface BearerAuthProps {
  config: BearerAuthConfig;
  onChange: (config: BearerAuthConfig) => void;
}

export function BearerAuth({ config, onChange }: BearerAuthProps) {
  return (
    <LinkableInput
      label="Token"
      value={config.token}
      onChange={(token) => onChange({ ...config, token })}
      placeholder="Enter token or {{VARIABLE}}"
    />
  );
}
