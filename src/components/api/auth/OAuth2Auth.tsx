import { useEffect, useRef, useState } from "react";
import { Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { showFirstError } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { StatusPill } from "@/components/ui/status-pill";
import { isTokenExpired } from "@/lib/apiRequest";
import { fetchOAuthToken, tokenActivityId } from "@/lib/apiSend";
import { formatDateTime } from "@/lib/dateUtils";
import { errorText } from "@/lib/errors";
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
  const setOAuthToken = useApiStore((s) => s.setOAuthToken);
  const [fetching, setFetching] = useState(false);
  const [error, setError] = useState("");
  /** Get token was pressed without a URL */
  const [checked, setChecked] = useState(false);
  const form = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const handleFetchToken = async () => {
    if (!config.token_url.trim()) {
      setChecked(true);
      requestAnimationFrame(() => showFirstError(form.current));
      return;
    }
    setFetching(true);
    setError("");
    try {
      const { token, expiresAt } = await fetchOAuthToken(request, config);
      setOAuthToken(request.id, token, expiresAt);
    } catch (err) {
      const { activities, dismissActivity, startActivity, failActivity } = useActivityStore.getState();
      const activityId = tokenActivityId(request.id);
      if (mounted.current) {
        dismissActivity(activityId);
        setError(errorText(err));
      } else if (!activities.some((a) => a.id === activityId)) {
        // It failed before the Island had started to show it
        startActivity({ id: activityId, title: "Getting an access token", detail: request.name });
        failActivity(activityId, { title: `Couldn't get a token for ${request.name}`, detail: errorText(err) });
      }
    } finally {
      setFetching(false);
    }
  };

  return (
    <div ref={form} className="space-y-3">
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Info className="size-3.5 shrink-0" />
        Client credentials, the one way Badami knows
      </p>
      <Field label="Token URL" error={checked && !config.token_url.trim() && "Enter the token URL first"}>
        {(control) => (
          <Input
            {...control}
            value={config.token_url}
            onChange={(e) => onChange({ ...config, token_url: e.target.value })}
            placeholder="https://auth.example.com/oauth/token"
            spellCheck={false}
            autoComplete="off"
            className="font-mono text-[13px]"
          />
        )}
      </Field>
      <LinkableInput
        label="Client ID"
        value={config.client_id}
        onChange={(client_id) => onChange({ ...config, client_id })}
        placeholder="Client ID or {{variable}}"
      />
      <LinkableInput
        label="Client secret"
        type="password"
        value={config.client_secret}
        onChange={(client_secret) => onChange({ ...config, client_secret })}
        placeholder="Client secret or {{variable}}"
      />
      <Field label="Scope" optional>
        {(control) => (
          <Input
            {...control}
            value={config.scope}
            onChange={(e) => onChange({ ...config, scope: e.target.value })}
            placeholder="read write"
            spellCheck={false}
            className="font-mono text-[13px]"
          />
        )}
      </Field>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-well px-4 py-3">
        <div className="space-y-1.5">
          <p className="text-[13px] font-semibold">Access token</p>
          <div role="status">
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
        </div>
        <Button
          size="sm"
          variant={config.cached_token && !isTokenExpired(config) ? "secondary" : "default"}
          onClick={() => void handleFetchToken()}
          loading={fetching}
        >
          {fetching ? "Getting token" : config.cached_token ? "Get a new token" : "Get token"}
        </Button>
      </div>
      <NoticeSlot>{error && <Notice title="No token">{error}</Notice>}</NoticeSlot>
    </div>
  );
}
