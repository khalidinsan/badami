import { useState } from "react";
import { AlertCircle, Eye, EyeOff, KeySquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { PasswordRequest } from "@/hooks/useDbConnection";
import { useDbStore } from "@/stores/dbStore";

interface PasswordDialogProps {
  request: PasswordRequest;
  onSubmit: (password: string, saveToKeychain: boolean) => void;
  onCancel: () => void;
}

/** Asks for the password of a connection that has none saved. */
export function PasswordDialog({ request, onSubmit, onCancel }: PasswordDialogProps) {
  const { connection, error } = request;
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);
  const [saveToKeychain, setSaveToKeychain] = useState(false);
  const connecting = useDbStore((s) => s.poolActivity[connection.id] === "connecting");

  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Connect to {connection.name}</DialogTitle>
          <DialogDescription>
            Enter the password{connection.username ? ` for ${connection.username}` : ""}. Leave it
            empty if the account has none.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!connecting) onSubmit(password, saveToKeychain && password !== "");
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="db-password" className="text-xs">
              Password
            </Label>
            <div className="relative">
              <Input
                id="db-password"
                type={visible ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="pr-9"
                autoComplete="off"
                autoFocus
              />
              <button
                type="button"
                aria-label={visible ? "Hide password" : "Show password"}
                onClick={() => setVisible((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                {visible ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>
          {error && !connecting && (
            <div role="alert" className="flex items-start gap-1.5 text-xs text-destructive">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 break-words">Couldn't connect. {error}</span>
            </div>
          )}
          <div className="flex items-center justify-between">
            <Label
              htmlFor="db-save-password"
              className="flex items-center gap-2 text-xs font-normal text-muted-foreground"
            >
              <KeySquare className="h-3.5 w-3.5" />
              Save to keychain once connected
            </Label>
            <Switch
              id="db-save-password"
              checked={saveToKeychain}
              onCheckedChange={setSaveToKeychain}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onCancel}>
              Cancel
            </Button>
            <Button type="submit" disabled={connecting}>
              {connecting ? "Connecting..." : "Connect"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
