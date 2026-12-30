import { useCallback, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Notice } from "@/components/settings/Notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CopyButton } from "@/components/ui/copy-button";
import { Field, PasswordInput } from "@/components/ui/field";
import { showFirstError } from "@/components/ui/motion";
import { NoticeSlot } from "@/components/ui/notice";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { errorText } from "@/lib/errors";
import { Steps } from "@/components/settings/Steps";

interface TursoDatabaseCreatorProps {
  onUseDatabase: (url: string, token: string) => void;
}

interface TursoOrg {
  slug: string;
  name: string;
  type: string;
}

interface TursoRegion {
  code: string;
  description: string;
}

type Step = "token" | "configure" | "created";
const STEPS: Step[] = ["token", "configure", "created"];

export function TursoDatabaseCreator({ onUseDatabase }: TursoDatabaseCreatorProps) {
  const [step, setStep] = useState<Step>("token");
  const [platformToken, setPlatformToken] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const [tokenMissing, setTokenMissing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  // Step 2 data
  const [orgs, setOrgs] = useState<TursoOrg[]>([]);
  const [regions, setRegions] = useState<TursoRegion[]>([]);
  const [selectedOrg, setSelectedOrg] = useState("");
  const [dbName, setDbName] = useState("badami-sync");
  const [selectedRegion, setSelectedRegion] = useState("");

  // Step 3 data
  const [createdUrl, setCreatedUrl] = useState("");
  const [createdToken, setCreatedToken] = useState("");
  const [creating, setCreating] = useState(false);

  const handleValidateToken = useCallback(async () => {
    if (!platformToken.trim()) return;
    setLoading(true);
    setError("");
    try {
      const [orgResult, regionResult] = await Promise.all([
        invoke<{ organizations?: TursoOrg[] }>("turso_list_organizations", {
          platformToken: platformToken.trim(),
        }),
        invoke<{ locations?: Record<string, string> }>("turso_list_regions", {
          platformToken: platformToken.trim(),
        }),
      ]);

      const orgList = orgResult.organizations ?? [];
      if (orgList.length === 0) {
        setError("No organizations found for this token. Check it in the Turso dashboard.");
        return;
      }
      setOrgs(orgList);
      setSelectedOrg(orgList[0].slug);

      // Transform locations map to array
      const locs = regionResult.locations ?? {};
      const regionList = Object.entries(locs).map(([code, desc]) => ({
        code,
        description: desc as string,
      }));
      setRegions(regionList);
      // Default to sin (Singapore) or first available
      const defaultRegion = regionList.find((r) => r.code === "sin")?.code ?? regionList[0]?.code ?? "";
      setSelectedRegion(defaultRegion);

      setStep("configure");
    } catch (err: unknown) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [platformToken]);

  const handleCreateDatabase = useCallback(async () => {
    if (!selectedOrg || !dbName.trim() || !selectedRegion) return;
    setCreating(true);
    setError("");
    try {
      // Create the database
      const dbResult = await invoke<{ database?: { Hostname?: string; hostname?: string } }>(
        "turso_create_database",
        {
          platformToken: platformToken.trim(),
          orgSlug: selectedOrg,
          dbName: dbName.trim(),
          region: selectedRegion,
        },
      );

      const hostname = dbResult.database?.Hostname ?? dbResult.database?.hostname ?? "";
      const url = hostname ? `libsql://${hostname}` : "";

      if (!url) {
        setError(
          "The database was created, but Turso sent no URL. Copy it from the Turso dashboard, then choose I have one.",
        );
        return;
      }

      // The database exists from here on, so creating it again would fail
      setCreatedUrl(url);
      setCreatedToken("");
      setStep("created");
      try {
        const tokenResult = await invoke<{ jwt?: string }>("turso_create_token", {
          platformToken: platformToken.trim(),
          orgSlug: selectedOrg,
          dbName: dbName.trim(),
        });
        if (!tokenResult.jwt) throw new Error("Turso sent no token");
        setCreatedToken(tokenResult.jwt);
      } catch (err) {
        setError(
          `The database was created, but its access token was not: ${errorText(err)}. Create a token in the Turso dashboard and paste it in the next step.`,
        );
      }
    } catch (err: unknown) {
      setError(errorText(err));
    } finally {
      setCreating(false);
    }
  }, [platformToken, selectedOrg, dbName, selectedRegion]);

  const problem = error && (
    <Notice
      tone="danger"
      title={
        step === "token"
          ? "Couldn't check the token"
          : step === "configure"
            ? "The database isn't ready"
            : "One step is left"
      }
    >
      {error}
    </Notice>
  );

  return (
    <Steps
      label="Create a database"
      current={STEPS.indexOf(step)}
      steps={[
        {
          title: "Turso token",
          aside: step !== "token" && "Accepted",
          content: step === "token" && (
            <form
              ref={form}
              noValidate
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (loading) return;
                if (platformToken.trim()) return void handleValidateToken();
                setTokenMissing(true);
                requestAnimationFrame(() => showFirstError(form.current));
              }}
            >
              <p className="text-ink-2">
                Badami creates the database in your own Turso account. For that it needs a{" "}
                <span className="font-medium text-foreground">Platform API token</span> from{" "}
                <span className="font-mono text-foreground">turso.tech/app/settings/api-tokens</span>.
              </p>
              <Field label="Platform API token" error={tokenMissing && "Enter a token first"}>
                {(c) => (
                  <PasswordInput
                    {...c}
                    value={platformToken}
                    onChange={(e) => {
                      setPlatformToken(e.target.value);
                      setTokenMissing(false);
                      setError("");
                    }}
                    placeholder="tp-"
                    className="font-mono text-[13px] md:text-[13px]"
                  />
                )}
              </Field>
              <NoticeSlot>{problem}</NoticeSlot>
              <Button type="submit" loading={loading}>
                {loading ? "Checking the token" : "Continue"}
              </Button>
            </form>
          ),
        },
        {
          title: "Name and place",
          content: step === "configure" && (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Organization">
                  {(c) => (
                    <Select value={selectedOrg} onValueChange={setSelectedOrg} disabled={creating}>
                      <SelectTrigger id={c.id} className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {orgs.map((org) => (
                          <SelectItem key={org.slug} value={org.slug} sub={org.type === "personal" ? "Personal" : undefined}>
                            {org.name || org.slug}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </Field>
                <Field label="Name" hint="Small letters, numbers, dashes" error={!dbName.trim() && "Give it a name"}>
                  {(c) => (
                    <Input
                      {...c}
                      value={dbName}
                      onChange={(e) => {
                        setDbName(e.target.value.replace(/[^a-z0-9-]/g, ""));
                        setError("");
                      }}
                      disabled={creating}
                      placeholder="badami-sync"
                      className="font-mono text-[13px] md:text-[13px]"
                    />
                  )}
                </Field>
              </div>
              <Field
                label="Region"
                hint="The closest one is the fastest"
                error={regions.length === 0 && "Turso sent no regions. Go back and try again."}
              >
                {(c) => (
                  <Select value={selectedRegion} onValueChange={setSelectedRegion} disabled={creating}>
                    <SelectTrigger id={c.id} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {regions.map((r) => (
                        <SelectItem key={r.code} value={r.code}>
                          {r.description} ({r.code})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </Field>
              <NoticeSlot>{problem}</NoticeSlot>
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  disabled={creating}
                  onClick={() => {
                    setStep("token");
                    setError("");
                  }}
                >
                  Back
                </Button>
                <Button onClick={() => void handleCreateDatabase()} loading={creating}>
                  {creating ? "Creating the database" : "Create database"}
                </Button>
              </div>
            </>
          ),
        },
        {
          title: "Use it",
          content: step === "created" && (
            <>
              <Notice tone="success" title="Your database is ready">
                Test it and turn on sync in the next step.
              </Notice>
              <NoticeSlot>{problem}</NoticeSlot>
              <dl className="space-y-3 rounded-2xl bg-well px-4 py-3">
                <CopyRow label="Address" text={createdUrl} shown={createdUrl} copyLabel="Copy address" />
                {createdToken && (
                  <CopyRow
                    label="Access token"
                    text={createdToken}
                    shown={`${createdToken.slice(0, 12)}••••••••`}
                    copyLabel="Copy token"
                  />
                )}
                {creating && (
                  <div role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Spinner className="size-3.5" />
                    Creating the access token
                  </div>
                )}
              </dl>
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  disabled={creating}
                  onClick={() => {
                    setStep("token");
                    setPlatformToken("");
                    setCreatedUrl("");
                    setCreatedToken("");
                    setError("");
                  }}
                >
                  Start over
                </Button>
                <Button onClick={() => onUseDatabase(createdUrl, createdToken)} disabled={creating}>
                  Use this database
                </Button>
              </div>
            </>
          ),
        },
      ]}
    />
  );
}

function CopyRow({ label, text, shown, copyLabel }: { label: string; text: string; shown: string; copyLabel: string }) {
  return (
    <div className="flex items-center gap-2">
      <div className="min-w-0 flex-1">
        <dt className="text-xs text-muted-foreground">{label}</dt>
        <dd className="truncate font-mono text-[13px]">{shown}</dd>
      </div>
      <CopyButton text={text} label={copyLabel} />
    </div>
  );
}
