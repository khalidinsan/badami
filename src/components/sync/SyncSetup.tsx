import { useRef, useState } from "react";
import { Cloud, Info, Wifi } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { Notice } from "@/components/settings/Notice";
import { openSettings } from "@/components/settings/openSettings";
import { SettingsSection } from "@/components/settings/SettingsSection";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Segmented } from "@/components/ui/segmented";
import { errorText } from "@/lib/errors";
import { describeSyncError } from "@/stores/syncStore";
import { SecretInput } from "./SecretInput";
import { Steps } from "./Steps";
import { TursoDatabaseCreator } from "./TursoDatabaseCreator";

type SetupTab = "quick" | "manual";
type TestResult = { ok: true; latency_ms: number } | { ok: false; error: string };

/** The reason, with the server's own words when there is a plainer way to say it. */
function testProblem(error: string): string {
  const { title, hint } = describeSyncError(error);
  return hint === error ? error : `${title} (${error}).`;
}

/** Turn on sync: with a new Turso database, or with one that exists. */
export function SyncSetup({
  initialUrl,
  hasMasterPassword,
  busy,
  onEnable,
  onEdit,
}: {
  initialUrl: string;
  hasMasterPassword: boolean;
  busy: boolean;
  onEnable: (url: string, token: string) => void;
  /** Something changed, so an older failure no longer applies */
  onEdit: () => void;
}) {
  const [tab, setTab] = useState<SetupTab>("quick");
  const [url, setUrl] = useState(initialUrl);
  const [token, setToken] = useState("");
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);
  const [showGuide, setShowGuide] = useState(false);
  // Changes with every edit, so a test never reports on values that are gone.
  const version = useRef(0);

  const edited = () => {
    version.current++;
    setTesting(false);
    setResult(null);
    onEdit();
  };

  const test = async () => {
    const tested = ++version.current;
    setTesting(true);
    setResult(null);
    let next: TestResult;
    try {
      next = await invoke<{ ok: true; latency_ms: number }>("test_sync_connection", {
        url: url.trim(),
        token: token.trim(),
      });
    } catch (err) {
      next = { ok: false, error: errorText(err) };
    }
    if (tested !== version.current) return;
    setResult(next);
    setTesting(false);
  };

  const missing = !url.trim() || !token.trim();

  return (
    <SettingsSection
      title="Turn on sync"
      icon={Cloud}
      desc="Sync your data across devices using Turso (SQLite cloud)."
      actions={
        <Segmented
          label="How to set up sync"
          value={tab}
          onChange={setTab}
          options={[
            { value: "quick", label: "New database", disabled: busy },
            { value: "manual", label: "I have one", disabled: busy },
          ]}
          className="bg-track"
        />
      }
    >
      {!hasMasterPassword && (
        <Notice
          tone="warning"
          title="Set a master password first"
          actions={
            <Button size="sm" variant="outline" onClick={() => openSettings("vault")}>
              Set a master password
            </Button>
          }
        >
          Without one, saved credentials can only be read on this computer.
        </Notice>
      )}

      {tab === "quick" ? (
        <TursoDatabaseCreator
          onUseDatabase={(dbUrl, dbToken) => {
            setUrl(dbUrl);
            setToken(dbToken);
            setTab("manual");
            edited();
          }}
        />
      ) : (
        <>
          <Steps
            label="Turn on sync"
            steps={["Enter the database", "Test it", "Turn on sync"]}
            current={missing ? 0 : result?.ok ? 2 : 1}
          />

          <div className="space-y-1.5">
            <Label htmlFor="sync-url">Turso database URL</Label>
            <Input
              id="sync-url"
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                edited();
              }}
              placeholder="libsql://your-db.turso.io"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className="font-mono text-[13px] md:text-[13px]"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sync-token">Auth token</Label>
            <SecretInput
              id="sync-token"
              value={token}
              onChange={(value) => {
                setToken(value);
                edited();
              }}
              placeholder="eyJhbGciOiJFZERTQSIs..."
            />
          </div>

          <Button
            variant="ghost"
            size="sm"
            aria-expanded={showGuide}
            onClick={() => setShowGuide(!showGuide)}
          >
            <Info />
            Where do I find these?
          </Button>
          {showGuide && (
            <div className="space-y-2 rounded-2xl bg-well px-4 py-3 text-[13px] text-ink-2">
              <ol className="list-inside list-decimal space-y-1">
                <li>
                  Create a free account at <span className="font-mono text-foreground">turso.tech</span>
                </li>
                <li>Create a new database from the Turso dashboard</li>
                <li>Generate an auth token for that database</li>
                <li>Paste the database URL and token here</li>
              </ol>
              <p>Use the same URL and token on all your devices to sync data between them.</p>
            </div>
          )}

          {result &&
            (result.ok ? (
              <Notice tone="success" title="The connection works">
                Your database answered in {result.latency_ms} ms.
              </Notice>
            ) : (
              <Notice tone="danger" title="The connection didn't work">
                {testProblem(result.error)}
              </Notice>
            ))}

          <p className="text-xs text-muted-foreground">
            Turning on sync uploads the data on this device. Badami can't be used while that runs,
            which can take a few minutes. After that, you can read everything while offline, but
            saving changes needs a connection.
          </p>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              loading={testing}
              onClick={() => void test()}
              disabled={busy || missing}
            >
              <Wifi />
              {testing ? "Testing" : "Test connection"}
            </Button>
            <Button
              loading={busy}
              onClick={() => onEnable(url.trim(), token.trim())}
              disabled={testing || missing}
            >
              {busy ? "Turning on sync" : "Turn on sync"}
            </Button>
            {missing && (
              <span className="text-xs text-muted-foreground">Enter the URL and token first</span>
            )}
          </div>
        </>
      )}
    </SettingsSection>
  );
}
