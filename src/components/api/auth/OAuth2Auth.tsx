import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { isTokenExpired } from "@/lib/apiRequest";
import { findUnresolved, loadApiVariables, resolveApiString } from "@/lib/apiVariables";
import { formatDateTime } from "@/lib/dateUtils";
import { errorText, toastError } from "@/lib/errors";
import { useApiStore } from "@/stores/apiStore";
import type { OAuth2AuthConfig } from "@/types/api";
import type { ApiRequestRow } from "@/types/db";
import { LinkableInput } from "./LinkableInput";

interface OAuth2AuthProps {
  request: ApiRequestRow;
  config: OAuth2AuthConfig;
  onChange: (config: OAuth2AuthConfig) => void;
}

async function fetchToken(request: ApiRequestRow, config: OAuth2AuthConfig) {
  const environment = useApiStore
    .getState()
    .environments[request.collection_id]?.find((e) => e.is_active === 1);
  const variables = await loadApiVariables(request.collection_id, environment?.id ?? null);
  const fields = [config.token_url, config.client_id, config.client_secret, config.scope];
  const unresolved = findUnresolved(fields, variables);
  if (unresolved.length > 0) throw new Error(`No value for ${unresolved.join(", ")}.`);

  const [tokenUrl, clientId, clientSecret, scope] = await Promise.all(
    fields.map((field) => resolveApiString(field, variables)),
  );
  const result = await invoke<{ access_token: string; expires_in?: number | string }>(
    "api_fetch_oauth2_token",
    { tokenUrl, clientId, clientSecret, scope },
  );
  const seconds = Number(result.expires_in);
  return {
    token: result.access_token,
    // Optional: without it, the lifetime is not known.
    expiresAt: seconds > 0 ? new Date(Date.now() + seconds * 1000).toISOString() : undefined,
  };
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
      const { token, expiresAt } = await fetchToken(request, config);
      setOAuthToken(request.id, token, expiresAt);
    } catch (err) {
      if (mounted.current) setError(errorText(err));
      else toastError(`Couldn't get a token for "${request.name}"`, err);
    } finally {
      setFetching(false);
    }
  };

  const textField = (field: "token_url" | "scope", label: string, placeholder: string) => (
    <div className="space-y-1.5">
      <Label htmlFor={`${id}-${field}`} className="text-xs">
        {label}
      </Label>
      <Input
        id={`${id}-${field}`}
        value={config[field]}
        onChange={(e) => onChange({ ...config, [field]: e.target.value })}
        placeholder={placeholder}
        className="h-8 text-xs"
      />
    </div>
  );

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-grant`} className="text-xs">
          Grant Type
        </Label>
        <Input
          id={`${id}-grant`}
          value="Client Credentials"
          disabled
          className="h-8 text-xs opacity-60"
        />
      </div>
      {textField("token_url", "Token URL", "https://auth.example.com/oauth/token")}
      <LinkableInput
        label="Client ID"
        value={config.client_id}
        onChange={(client_id) => onChange({ ...config, client_id })}
        placeholder="Client ID or {{VARIABLE}}"
      />
      <LinkableInput
        label="Client Secret"
        type="password"
        value={config.client_secret}
        onChange={(client_secret) => onChange({ ...config, client_secret })}
        placeholder="Client Secret or {{VARIABLE}}"
      />
      {textField("scope", "Scope", "read write")}

      <div className="rounded-md border border-border/50 bg-muted/20 p-3">
        <div className="flex items-center justify-between">
          <div className="space-y-0.5">
            <p className="text-xs font-medium">Access Token</p>
            {!config.cached_token ? (
              <p className="text-[11px] text-muted-foreground">No token yet</p>
            ) : isTokenExpired(config) ? (
              <p className="text-[11px] text-yellow-500">Token expired. Get a new one.</p>
            ) : (
              <div className="flex items-center gap-1 text-[11px] text-green-500">
                <CheckCircle2 className="h-3 w-3" />
                {config.token_expires_at
                  ? `Valid until ${formatDateTime(config.token_expires_at)}`
                  : "Token ready"}
              </div>
            )}
          </div>
          <Button
            size="sm"
            className="h-7 gap-1.5 text-xs"
            onClick={handleFetchToken}
            disabled={fetching || !config.token_url.trim()}
          >
            {fetching && <Loader2 className="h-3 w-3 animate-spin" />}
            {fetching ? "Getting token..." : "Get Token"}
          </Button>
        </div>
        {error && (
          <div role="alert" className="mt-2 flex items-start gap-1.5 text-[11px] text-red-400">
            <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
            <span className="break-words">{error}</span>
          </div>
        )}
      </div>
    </div>
  );
}
