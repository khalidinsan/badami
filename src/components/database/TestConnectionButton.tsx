import { useState, useEffect, useRef } from "react";
import { Zap, CheckCircle2, XCircle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { invoke } from "@tauri-apps/api/core";
import { resolveCredentialField } from "@/lib/credentialSecret";
import { resolveSshTunnel } from "@/lib/sshTunnel";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";

interface TestResult {
  success: boolean;
  message: string;
  latency_ms: number;
}

interface TestConnectionButtonProps {
  params: {
    connection_id: string;
    engine: string;
    host?: string | null;
    port?: number | null;
    database_name?: string | null;
    username?: string | null;
    password?: string | null;
    credential_id?: string | null;
    credential_field?: string | null;
    sqlite_file_path?: string | null;
    use_ssl?: boolean;
    ssl_mode?: string;
    ssl_ca_path?: string;
    ssl_cert_path?: string;
    ssl_key_path?: string;
    _use_ssh_tunnel?: boolean;
    _ssh_server_id?: string | null;
    _has_saved_password?: boolean;
  };
  onResult: (result: TestResult | null) => void;
}

export function TestConnectionButton({ params, onResult }: TestConnectionButtonProps) {
  const [testing, setTesting] = useState(false);

  const run = useRef(0);

  // A result only counts for the settings it was tested with
  const settings = JSON.stringify(params);
  useEffect(() => {
    run.current++;
    setTesting(false);
    onResult(null);
  }, [settings, onResult]);

  const handleTest = async () => {
    const current = ++run.current;
    const report = (result: TestResult) => {
      if (run.current === current) onResult(result);
    };
    setTesting(true);
    onResult(null);
    try {
      // If the form signals a saved keychain password exists but no explicit password
      // was typed, fetch it from keychain before testing.
      let effectivePassword = params.password ?? null;
      if (!effectivePassword && params._has_saved_password && params.connection_id !== "test") {
        effectivePassword = await invoke<string>("get_db_password", {
          connectionId: params.connection_id,
        }).catch(() => null);
      }
      if (params.engine !== "sqlite" && params.credential_id) {
        effectivePassword = await resolveCredentialField(
          params.credential_id,
          params.credential_field ?? "password",
        );
      }
      const {
        _has_saved_password: _,
        _use_ssh_tunnel: useSshTunnel,
        _ssh_server_id: sshServerId,
        ...testParams
      } = params;
      // No preferred port: the saved connection may already be using it.
      const sshTunnel = useSshTunnel
        ? await resolveSshTunnel(sshServerId ?? null, null)
        : null;
      const r = await invoke<TestResult>("dbc_test_connection", {
        params: { ...testParams, password: effectivePassword, ssh_tunnel: sshTunnel },
      });
      report(r);
    } catch (err) {
      report({ success: false, message: errorText(err), latency_ms: 0 });
    } finally {
      if (run.current === current) setTesting(false);
    }
  };

  return (
    <Button
      variant="outline"
      size="sm"
      onClick={handleTest}
      disabled={testing}
    >
      {testing ? (
        <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
      ) : (
        <Zap className="mr-1.5 h-3.5 w-3.5" />
      )}
      {testing ? "Testing..." : "Test connection"}
    </Button>
  );
}

// Exported separately so the parent can place it wherever it wants
export function TestConnectionResult({ result }: { result: { success: boolean; message: string; latency_ms: number } | null }) {
  if (!result) return null;
  return (
    <div
      className={cn(
        "flex max-h-32 items-start gap-1.5 overflow-y-auto rounded-md border px-3 py-1.5 text-xs",
        result.success
          ? "border-green-500/30 bg-green-500/10 text-green-600 dark:text-green-400"
          : "border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400",
      )}
    >
      {result.success ? (
        <CheckCircle2 className="mt-px h-3.5 w-3.5 shrink-0" />
      ) : (
        <XCircle className="mt-px h-3.5 w-3.5 shrink-0" />
      )}
      <span className="min-w-0 break-words">{result.message}</span>
      {result.success && (
        <span className="shrink-0 text-muted-foreground">({result.latency_ms}ms)</span>
      )}
    </div>
  );
}
