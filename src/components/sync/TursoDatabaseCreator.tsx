import { useState, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowRight, Copy, Rocket } from "lucide-react";
import { Notice } from "@/components/settings/Notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "sonner";
import { errorText, toastError } from "@/lib/errors";
import { SecretInput } from "./SecretInput";
import { Steps } from "./Steps";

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

  const copyToClipboard = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${label} copied`);
    } catch (err) {
      toastError(`Couldn't copy the ${label.toLowerCase()}`, err);
    }
  };

  return (
    <div className="space-y-4">
      <Steps
        label="Create a database"
        steps={["Turso token", "Name and place", "Use it"]}
        current={STEPS.indexOf(step)}
      />

      {error && (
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
      )}

      {step === "token" && (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!loading) void handleValidateToken();
          }}
        >
          <p className="text-[13px] text-ink-2">
            Create a new Turso database without leaving the app. You need a{" "}
            <span className="font-medium text-foreground">Platform API token</span> from{" "}
            <span className="font-mono text-foreground">turso.tech/app/settings/api-tokens</span>.
          </p>
          <div className="space-y-1.5">
            <Label htmlFor="platform-token">Platform API token</Label>
            <SecretInput
              id="platform-token"
              value={platformToken}
              onChange={(value) => {
                setPlatformToken(value);
                setError("");
              }}
              placeholder="tp-xxxxxxxxxxxxxxxx"
            />
          </div>
          <div className="flex items-center gap-3">
            <Button type="submit" loading={loading} disabled={!platformToken.trim()}>
              {loading ? "Checking the token" : "Continue"}
              <ArrowRight />
            </Button>
            {!platformToken.trim() && (
              <span className="text-xs text-muted-foreground">Enter a token first</span>
            )}
          </div>
        </form>
      )}

      {step === "configure" && (
        <>
          <div className="space-y-1.5">
            <Label htmlFor="org">Organization</Label>
            <Select value={selectedOrg} onValueChange={setSelectedOrg} disabled={creating}>
              <SelectTrigger id="org" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {orgs.map((org) => (
                  <SelectItem key={org.slug} value={org.slug}>
                    {org.name || org.slug}
                    {org.type === "personal" && " (personal)"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="db-name">Database name</Label>
            <Input
              id="db-name"
              value={dbName}
              onChange={(e) => {
                setDbName(e.target.value.replace(/[^a-z0-9-]/g, ""));
                setError("");
              }}
              disabled={creating}
              placeholder="badami-sync"
              className="font-mono text-[13px] md:text-[13px]"
            />
            <p className="text-xs text-muted-foreground">Small letters, numbers, and dashes</p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="region">Region</Label>
            <Select value={selectedRegion} onValueChange={setSelectedRegion} disabled={creating}>
              <SelectTrigger id="region" className="w-full">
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
            <p className="text-xs text-muted-foreground">
              {regions.length === 0
                ? "Turso sent no regions. Go back and try again."
                : "The closest one to you is the fastest"}
            </p>
          </div>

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
            <Button
              onClick={handleCreateDatabase}
              loading={creating}
              disabled={!dbName.trim() || !selectedRegion}
            >
              <Rocket />
              {creating ? "Creating the database" : "Create database"}
            </Button>
          </div>
        </>
      )}

      {step === "created" && (
        <>
          <Notice tone="success" title="Your database is ready">
            Test it and turn on sync in the next step.
          </Notice>

          <dl className="space-y-3 rounded-2xl bg-well px-4 py-3">
            <CopyRow
              label="Database URL"
              text={createdUrl}
              copyLabel="Copy URL"
              onCopy={() => void copyToClipboard(createdUrl, "URL")}
            />
            {createdToken && (
              <CopyRow
                label="Auth token"
                text={`${createdToken.slice(0, 12)}••••••••`}
                copyLabel="Copy token"
                onCopy={() => void copyToClipboard(createdToken, "Token")}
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
              <ArrowRight />
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function CopyRow({
  label,
  text,
  copyLabel,
  onCopy,
}: {
  label: string;
  text: string;
  copyLabel: string;
  onCopy: () => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <div className="min-w-0 flex-1">
        <dt className="text-xs text-muted-foreground">{label}</dt>
        <dd className="truncate font-mono text-[13px]">{text}</dd>
      </div>
      <Button variant="ghost" size="icon-sm" aria-label={copyLabel} onClick={onCopy}>
        <Copy />
      </Button>
    </div>
  );
}
