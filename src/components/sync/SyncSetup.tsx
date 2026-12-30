import { useRef, useState } from "react";
import { CloudUpload, Info, PlugZap } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { Notice } from "@/components/settings/Notice";
import { openSettings } from "@/components/settings/openSettings";
import { SettingsSection } from "@/components/settings/SettingsSection";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, PasswordInput } from "@/components/ui/field";
import { Collapse, showFirstError, StepSlide } from "@/components/ui/motion";
import { NoticeSlot } from "@/components/ui/notice";
import { Segmented } from "@/components/ui/segmented";
import { errorText } from "@/lib/errors";
import { describeSyncError } from "@/stores/syncStore";
import { Steps } from "@/components/settings/Steps";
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
  const form = useRef<HTMLDivElement>(null);
  /** Pressed too early: the fields say what is missing */
  const [tried, setTried] = useState(false);
  const isComplete = () => {
    if (!missing) return true;
    setTried(true);
    requestAnimationFrame(() => showFirstError(form.current));
    return false;
  };

  return (
    <SettingsSection
      title="Turn on sync"
      desc="One database for all your computers"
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

      <div ref={form}>
      <StepSlide step={tab === "quick" ? 0 : 1}>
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
          <Steps
            label="Turn on sync"
            current={missing ? 0 : result?.ok ? 2 : 1}
            steps={[
              {
                title: "Enter the database",
                content: (
                  <>
                    <Field label="Address" error={tried && !url.trim() && "Enter the address of the database"}>
                      {(c) => (
                        <Input
                          {...c}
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
                      )}
                    </Field>
                    <Field label="Access token" error={tried && !token.trim() && "Enter the access token"}>
                      {(c) => (
                        <PasswordInput
                          {...c}
                          value={token}
                          onChange={(e) => {
                            setToken(e.target.value);
                            edited();
                          }}
                          placeholder="eyJ"
                          className="font-mono text-[13px] md:text-[13px]"
                        />
                      )}
                    </Field>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="-ml-2.5 text-blue-ink"
                      aria-expanded={showGuide}
                      onClick={() => setShowGuide(!showGuide)}
                    >
                      <Info />
                      Where do I find these?
                    </Button>
                    <Collapse open={showGuide}>
                      <div className="space-y-2 rounded-2xl bg-well px-4 py-3 text-[13px] text-ink-2">
                        <ol className="list-inside list-decimal space-y-1">
                          <li>
                            Create a free account at <span className="font-mono text-foreground">turso.tech</span>
                          </li>
                          <li>Create a new database in the Turso dashboard</li>
                          <li>Create an access token for that database</li>
                          <li>Paste the address and the token here</li>
                        </ol>
                        <p>Use the same address and token on all your computers.</p>
                      </div>
                    </Collapse>
                  </>
                ),
              },
              {
                title: "Test it",
                content: (
                  <>
                    {!result?.ok && (
                      <Button variant="secondary" size="sm" loading={testing} onClick={() => isComplete() && void test()} disabled={busy}>
                        <PlugZap />
                        {testing ? "Testing" : "Test connection"}
                      </Button>
                    )}
                    <NoticeSlot>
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
                    </NoticeSlot>
                  </>
                ),
              },
              {
                title: "Turn on sync",
                content: (
                  <>
                    <p className="text-ink-2">
                      Uploads the data of this computer. Badami can't be used while that runs, which can take a few
                      minutes. After that, you can read everything while offline, but saving changes needs a connection.
                    </p>
                    <Button
                      loading={busy}
                      onClick={() => isComplete() && onEnable(url.trim(), token.trim())}
                      disabled={testing}
                    >
                      <CloudUpload />
                      {busy ? "Turning on sync" : "Turn on sync"}
                    </Button>
                  </>
                ),
              },
            ]}
          />
      )}
      </StepSlide>
      </div>
    </SettingsSection>
  );
}
