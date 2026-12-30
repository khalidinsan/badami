import { useState } from "react";
import { Link2 } from "lucide-react";
import { Field, PasswordInput } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { parseCredentialLink } from "@/lib/apiVariables";
import { CredentialPicker } from "../CredentialPicker";
import { LinkedCredential } from "../LinkedCredential";

interface LinkableInputProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: "text" | "password";
}

/** A text field whose value can also come from a saved credential. */
export function LinkableInput({
  label,
  value,
  onChange,
  placeholder,
  type = "text",
}: LinkableInputProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const link = parseCredentialLink(value);
  const pick = (
    <button
      type="button"
      onClick={() => setPickerOpen(true)}
      className="flex h-7 items-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-ink-2 outline-none hover:bg-track hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5"
    >
      <Link2 />
      {link ? "Change" : "Use a credential"}
    </button>
  );

  return (
    <>
      <Field label={label}>
        {(control) => {
          const field = {
            ...control,
            value,
            onChange: (e: { target: { value: string } }) => onChange(e.target.value),
            placeholder,
            spellCheck: false,
          };
          if (link) {
            return (
              <div className="flex items-center gap-1">
                <LinkedCredential credentialId={link.id} field={link.field} onUnlink={() => onChange("")} />
                {pick}
              </div>
            );
          }
          return type === "password" ? (
            <PasswordInput {...field} actions={pick} className="pr-[184px] text-[13px]" />
          ) : (
            <div className="relative">
              <Input {...field} autoComplete="off" className="pr-[148px] font-mono text-[13px]" />
              <span className="absolute inset-y-1 right-1">{pick}</span>
            </div>
          );
        }}
      </Field>
      <CredentialPicker
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onSelect={(credential, fieldKey) => onChange(`{{CRED:${credential.id}:${fieldKey}}}`)}
      />
    </>
  );
}
