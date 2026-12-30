import type { BasicAuthConfig } from "@/types/api";
import { LinkableInput } from "./LinkableInput";

interface BasicAuthProps {
  config: BasicAuthConfig;
  onChange: (config: BasicAuthConfig) => void;
}

export function BasicAuth({ config, onChange }: BasicAuthProps) {
  return (
    <div className="space-y-3">
      <LinkableInput
        label="Username"
        value={config.username}
        onChange={(username) => onChange({ ...config, username })}
        placeholder="Username or {{variable}}"
      />
      <LinkableInput
        label="Password"
        type="password"
        value={config.password}
        onChange={(password) => onChange({ ...config, password })}
        placeholder="Password or {{variable}}"
      />
    </div>
  );
}
