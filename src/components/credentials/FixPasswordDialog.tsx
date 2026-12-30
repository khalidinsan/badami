import { useEffect, useState } from "react";
import { ExternalLink, RefreshCw, ShieldCheck } from "lucide-react";
import { Steps } from "@/components/settings/Steps";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFoot, DialogForm, DialogHead } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { Tip } from "@/components/ui/tooltip";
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
export function FixPasswordDialog({
  credential,
  onClose,
  onSaved,
}: {
  credential: CredentialRow;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { result, error: generateError, generate, keep } = usePasswordGenerator();
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [missing, setMissing] = useState(false);
  /** How far the user is, as far as Badami can see it */
  const [step, setStep] = useState(0);
  const forward = (to: number) => setStep((now) => Math.max(now, to));
  const website = credential.urls.find((u) => websiteUrl(u.url))?.url;

  useEffect(() => {
    void generate();
  }, [generate]);
  useEffect(() => {
    if (result) setPassword(result.password);
  }, [result]);

  const readCurrent = async () => {
    const row = (await readCredential(credential.id))?.fields.find((f) => f.field_key === KEY);
    const value = row ? await readField(row) : "";
    if (!value) throw new Error("There is no password that can be read.");
    return value;
  };

  const save = async () => {
    if (saving) return;
    if (!password) return setMissing(true);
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
      onSaved();
      onClose();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };

  const copyNew = () => {
    keep(password);
    forward(2);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent size="md" stay>
        <DialogForm onSubmit={() => void save()}>
          <DialogHead
            lead={ShieldCheck}
            title="Change the password"
            description={[itemName(credential), credential.username].filter(Boolean).join(", ")}
          />
          <DialogBody>
            <Steps
              current={step}
              steps={[
                {
                  title: "Sign in with the one you have now",
                  content: (
                    <div className="flex flex-wrap gap-1.5">
                      {website && (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            void openWebsite(website);
                            forward(1);
                          }}
                        >
                          <ExternalLink />
                          Open website
                        </Button>
                      )}
                      {credential.username && (
                        <CopyButton value={credential.username} label="username" text="Username" />
                      )}
                      <CopyButton
                        value={readCurrent}
                        label="current password"
                        text="Password"
                        onCopied={() => forward(1)}
                      />
                    </div>
                  ),
                },
                {
                  title: "Give the site this new one",
                  content: (
                    <Field label="New password" error={missing && "Enter the new password"}>
                      {(c) => (
                        <div className="space-y-2">
                          <SensitiveField
                            {...c}
                            name="New password"
                            value={password}
                            onChange={(next) => {
                              setPassword(next);
                              setMissing(false);
                            }}
                            inputClassName="pr-[104px]"
                            actions={
                              <>
                                <Tip label="Make another">
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-sm"
                                    className="text-blue-ink"
                                    aria-label="Make another password"
                                    onClick={() => void generate()}
                                  >
                                    <RefreshCw />
                                  </Button>
                                </Tip>
                                <CopyButton compact value={password} label="new password" onCopied={copyNew} />
                              </>
                            }
                          />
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
                        </div>
                      )}
                    </Field>
                  ),
                },
                {
                  title: "Save it here once the site took it",
                  content: (
                    <p className="text-xs text-muted-foreground">
                      The one you have now goes to Earlier passwords, in case the site didn't take the new one.
                    </p>
                  ),
                },
              ]}
            />
          </DialogBody>
          <NoticeSlot className="px-6 pb-3">
            {error && (
              <Notice tone="danger" title="Couldn't save the new password">
                {error}
              </Notice>
            )}
          </NoticeSlot>
          <DialogFoot>
            <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" loading={saving}>
              {saving ? "Encrypting and saving" : "Save new password"}
            </Button>
          </DialogFoot>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}
