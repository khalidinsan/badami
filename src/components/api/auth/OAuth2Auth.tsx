import { useEffect, useId, useRef, useState } from "react";
import { AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatusPill } from "@/components/ui/status-pill";
import { isTokenExpired } from "@/lib/apiRequest";
import { fetchOAuthToken, tokenActivityId } from "@/lib/apiSend";
import { formatDateTime } from "@/lib/dateUtils";
import { errorText, toastError } from "@/lib/errors";
import { useActivityStore } from "@/stores/activityStore";
import { useApiStore } from "@/stores/apiStore";
import type { OAuth2AuthConfig } from "@/types/api";
import type { ApiRequestRow } from "@/types/db";
import { LinkableInput } from "./LinkableInput";

interface OAuth2AuthProps {
  request: ApiRequestRow;
  config: OAuth2AuthConfig;
  onChange: (config: OAuth2AuthConfig) => void;
}

export function OAuth2Auth({ request, config, onChange }: OAuth2AuthProps) {
  const id = useId();
  const setOAuthToken = useApiStore((s) => s.setOAuthToken);
  const [fetching, setFetching] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const handleFetchToken = async () => {
    setFetching(true);
    setError("");
    try {
      const { token, expiresAt } = await fetchOAuthToken(request, config);
      setOAuthToken(request.id, token, expiresAt);
    } catch (err) {
      const { activities, dismissActivity } = useActivityStore.getState();
      const activityId = tokenActivityId(request.id);
      if (mounted.current) {
        dismissActivity(activityId);
        setError(errorText(err));
      } else if (!activities.some((a) => a.id === activityId)) {
        // Otherwise the Island says it.
        toastError(`Couldn't get a token for "${request.name}"`, err);
      }
    } finally {
      setFetching(false);
    }
  };

  const textField = (field: "token_url" | "scope", label: string, placeholder: string) => (
    <div className="space-y-1.5">
      <Label htmlFor={`${id}-${field}`} className="text-[13px]">
        {label}
      </Label>
      <Input
        id={`${id}-${field}`}
        value={config[field]}
        onChange={(e) => onChange({ ...config, [field]: e.target.value })}
        placeholder={placeholder}
      />
    </div>
  );

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-grant`} className="text-[13px]">
          Grant type
        </Label>
        <Input id={`${id}-grant`} value="Client credentials" disabled />
      </div>
      {textField("token_url", "Token URL", "https://auth.example.com/oauth/token")}
      <LinkableInput
        label="Client ID"
        value={config.client_id}
        onChange={(client_id) => onChange({ ...config, client_id })}
        placeholder="Client ID or {{VARIABLE}}"
      />
      <LinkableInput
        label="Client secret"
        type="password"
        value={config.client_secret}
        onChange={(client_secret) => onChange({ ...config, client_secret })}
        placeholder="Client secret or {{VARIABLE}}"
      />
      {textField("scope", "Scope", "read write")}

      <div className="rounded-2xl bg-well px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <p className="text-[13px] font-semibold">Access token</p>
            {fetching ? (
              <StatusPill tone="working">Asking the token server</StatusPill>
            ) : !config.cached_token ? (
              <StatusPill tone="idle">No token yet</StatusPill>
            ) : isTokenExpired(config) ? (
              <StatusPill tone="slow">Expired. Get a new one</StatusPill>
            ) : (
              <StatusPill tone="ok">
                {config.token_expires_at
                  ? `Valid until ${formatDateTime(config.token_expires_at)}`
                  : "Token ready"}
              </StatusPill>
            )}
          </div>
          <div className="flex items-center gap-2">
            {!config.token_url.trim() && (
              <span className="text-xs text-muted-foreground">Enter the token URL first</span>
            )}
            <Button
              size="sm"
              onClick={handleFetchToken}
              loading={fetching}
              disabled={!config.token_url.trim()}
            >
              {fetching ? "Getting token" : "Get token"}
            </Button>
          </div>
        </div>
        {error && (
          <div role="alert" className="mt-2 flex items-start gap-1.5 text-xs text-danger-ink">
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
            <span className="min-w-0 break-words">{error}</span>
          </div>
        )}
      </div>
    </div>
  );
}
