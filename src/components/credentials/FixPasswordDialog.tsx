import { useEffect, useState } from "react";
import { ExternalLink, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Notice } from "@/components/settings/Notice";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { usePasswordGenerator } from "@/hooks/usePasswordGenerator";
import { emptyPatch, readField, savePatch } from "@/lib/credentialPatch";
import { errorText } from "@/lib/errors";
import { openWebsite, websiteUrl } from "@/lib/openWebsite";
import { readCredential } from "@/lib/vaultItems";
import type { CredentialType } from "@/types/credential";
import type { CredentialRow } from "@/types/db";
import { CopyButton } from "./CopyButton";
import { itemName } from "./itemFilter";
import { SensitiveField } from "./SensitiveField";
import { scoreOfBits, StrengthMeter } from "./StrengthMeter";

/** The health check only looks at this field, whatever the type of the item. */
const KEY = "password";

/** Change a password: at the website first, then here. */
export function FixPasswordDialog({ credential, onClose }: { credential: CredentialRow; onClose: () => void }) {
  const { result, error: generateError, generate, keep } = usePasswordGenerator();
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const website = credential.urls.find((u) => websiteUrl(u.url))?.url;

  useEffect(() => {
    void generate();
  }, [generate]);
  useEffect(() => {
    if (result) setPassword(result.password);
  }, [result]);

  const readPresent = async () => {
    const row = (await readCredential(credential.id))?.fields.find((f) => f.field_key === KEY);
    const value = row ? await readField(row) : "";
    if (!value) throw new Error("There is no password that can be read.");
    return value;
  };

  const save = async () => {
    if (saving || !password) return;
    setSaving(true);
    setError("");
    try {
      const stored = await readCredential(credential.id);
      if (!stored) throw new Error("The item no longer exists.");
      const patch = emptyPatch();
      const label = stored.fields.find((f) => f.field_key === KEY)?.field_label ?? "Password";
      patch.fields.set(KEY, { label, sensitive: true, value: password });
      await savePatch(stored, credential.type as CredentialType, patch);
      keep(password);
      toast.success("New password saved", { description: "The one before is in the earlier passwords." });
      onClose();
    } catch (err) {
      setError(`Couldn't save. ${errorText(err)}`);
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent
        className="max-h-[90vh] overflow-y-auto sm:max-w-md"
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>Change the password</DialogTitle>
          <DialogDescription>
            {[itemName(credential), credential.username].filter(Boolean).join(", ")}
          </DialogDescription>
        </DialogHeader>
        <ol className="space-y-4 text-[13px]">
          <Step number={1} title="Sign in with the present password">
            <div className="flex flex-wrap gap-1.5">
              {website && (
                <Button size="sm" variant="secondary" onClick={() => void openWebsite(website)}>
                  <ExternalLink />
                  Open website
                </Button>
              )}
              {credential.username && <CopyButton value={credential.username} label="username" text="Username" />}
              <CopyButton value={readPresent} label="present password" text="Present password" />
            </div>
          </Step>
          <Step number={2} title="Give the site this new one">
            <div className="flex items-center gap-1.5">
              <SensitiveField name="New password" value={password} onChange={setPassword} className="min-w-0 flex-1" />
              <Button
                variant="ghost"
                size="icon"
                aria-label="Make another password"
                title="Make another one"
                onClick={() => void generate()}
              >
                <RefreshCw />
              </Button>
              <CopyButton value={password} label="new password" onCopied={() => keep(password)} />
            </div>
            {result && password === result.password && (
              <StrengthMeter
                score={scoreOfBits(result.entropy_bits)}
                detail={`${Math.floor(result.entropy_bits)} bits`}
              />
            )}
            {generateError !== null && (
              <p role="alert" className="text-xs text-danger-ink">
                Couldn't make a password: {errorText(generateError)}
              </p>
            )}
          </Step>
          <Step number={3} title="Save it here once the site took it">
            <p className="text-xs text-muted-foreground">
              The present password is kept in the earlier passwords, in case the site didn't take the new one.
            </p>
          </Step>
        </ol>
        {error && <Notice tone="danger">{error}</Notice>}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} loading={saving} disabled={!password}>
            {saving ? "Encrypting and saving" : "Save new password"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Step({ number, title, children }: { number: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="grid size-6 shrink-0 place-items-center rounded-full bg-blue-soft text-xs font-semibold text-blue-ink">
        {number}
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        <p className="leading-6 font-medium">{title}</p>
        {children}
      </div>
    </li>
  );
}
