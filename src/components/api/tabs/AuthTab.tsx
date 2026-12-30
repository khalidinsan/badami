import type { AuthType, AuthConfig } from "@/types/api";
import { KeyRound, LockOpen, RefreshCw, Ticket, UserRound } from "lucide-react";
import type { ApiRequestRow } from "@/types/db";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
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
    <div className="space-y-4 pt-1">
      <div>
        <Select value={request.auth_type} onValueChange={(v) => onTypeChange(v as AuthType)}>
          <SelectTrigger size="sm" className="w-48" aria-label="Authorization type">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none" icon={LockOpen} sub="Sent as it is">
              No auth
            </SelectItem>
            <SelectItem value="bearer" icon={Ticket} sub="One token in a header">
              Bearer token
            </SelectItem>
            <SelectItem value="basic" icon={UserRound} sub="Name and password">
              Basic auth
            </SelectItem>
            <SelectItem value="api_key" icon={KeyRound} sub="In a header or the address">
              API key
            </SelectItem>
            <SelectItem value="oauth2" icon={RefreshCw} sub="Badami gets the token">
              OAuth 2.0
            </SelectItem>
          </SelectContent>
        </Select>
      </div>

      {!config && (
        <p className="py-4 text-center text-[13px] text-muted-foreground">
          This request is sent without auth. Choose a type to add it.
        </p>
      )}
      <div key={config?.type} className="motion-page max-w-xl">
        {config?.type === "bearer" && <BearerAuth config={config} onChange={onConfigChange} />}
        {config?.type === "basic" && <BasicAuth config={config} onChange={onConfigChange} />}
        {config?.type === "api_key" && <ApiKeyAuth config={config} onChange={onConfigChange} />}
        {config?.type === "oauth2" && <OAuth2Auth request={request} config={config} onChange={onConfigChange} />}
      </div>
    </div>
  );
}
