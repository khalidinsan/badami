import { useId, useState } from "react";
import { Link2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
  const id = useId();
  const [pickerOpen, setPickerOpen] = useState(false);
  const link = parseCredentialLink(value);

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
      <div className="flex items-center gap-2">
        {link ? (
          <LinkedCredential
            credentialId={link.id}
            field={link.field}
            onUnlink={() => onChange("")}
          />
        ) : (
          <Input
            id={id}
            type={type}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={placeholder}
            className="h-8 flex-1 font-mono text-xs"
          />
        )}
        <Button
          variant="outline"
          size="sm"
          className="h-8 gap-1.5 text-xs"
          onClick={() => setPickerOpen(true)}
        >
          <Link2 className="h-3 w-3" />
          {link ? "Change" : "Link"}
        </Button>
      </div>
      <CredentialPicker
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onSelect={(credential, fieldKey) => onChange(`{{CRED:${credential.id}:${fieldKey}}}`)}
      />
    </div>
  );
}
