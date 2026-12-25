import type { AuthType, AuthConfig } from "@/types/api";
import type { ApiRequestRow } from "@/types/db";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { BearerAuth } from "../auth/BearerAuth";
import { BasicAuth } from "../auth/BasicAuth";
import { ApiKeyAuth } from "../auth/ApiKeyAuth";
import { OAuth2Auth } from "../auth/OAuth2Auth";

interface AuthTabProps {
  request: ApiRequestRow;
  config: AuthConfig | null;
  onTypeChange: (type: AuthType) => void;
  onConfigChange: (config: AuthConfig) => void;
}

export function AuthTab({ request, config, onTypeChange, onConfigChange }: AuthTabProps) {
  return (
    <div className="p-3">
      <div className="mb-4">
        <Select value={request.auth_type} onValueChange={(v) => onTypeChange(v as AuthType)}>
          <SelectTrigger className="h-7 w-48 text-xs" aria-label="Authorization type">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">No Auth</SelectItem>
            <SelectItem value="bearer">Bearer Token</SelectItem>
            <SelectItem value="basic">Basic Auth</SelectItem>
            <SelectItem value="api_key">API Key</SelectItem>
            <SelectItem value="oauth2">OAuth 2.0</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {!config && (
        <p className="py-6 text-center text-sm text-muted-foreground">
          This request does not use any authorization
        </p>
      )}
      {config?.type === "bearer" && <BearerAuth config={config} onChange={onConfigChange} />}
      {config?.type === "basic" && <BasicAuth config={config} onChange={onConfigChange} />}
      {config?.type === "api_key" && <ApiKeyAuth config={config} onChange={onConfigChange} />}
      {config?.type === "oauth2" && (
        <OAuth2Auth request={request} config={config} onChange={onConfigChange} />
      )}
    </div>
  );
}
