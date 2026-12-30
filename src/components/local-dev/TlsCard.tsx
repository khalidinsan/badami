import { useEffect, useState } from "react";
import { Lock, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ErrorState, LoadingState } from "@/components/ui/view-state";
import { shortPath } from "@/components/local-dev/serviceView";
import { LoadErrorNote } from "@/components/local-dev/LoadErrorNote";
import { CodeBlock, Fact, Hint, Section } from "@/components/local-dev/Section";
import { useLocalDevStore } from "@/stores/localDevStore";
import type { TrustCaResult } from "@/types/localDev";

/**
 * TLS panel inside Settings. Covers two orthogonal things:
 *
 *   1. **The local CA** — exists on disk? trusted in the System keychain?
 *      Trusting it is the one admin-prompt step that makes `https://*.test`
 *      not warn in every browser. Per-site certs are useless without this.
 *
 *   2. **Secured sites** — a read-only listing of what currently has a leaf
 *      cert on disk + the `BADAMI_SECURED=1` marker in its nginx conf. The
 *      actual Secure / Unsecure toggle lives on each site row in `SitesPanel`;
 *      duplicating it here would create two sources of truth.
 */
export function TlsCard() {
  const tlsStatus = useLocalDevStore((s) => s.tlsStatus);
  const tlsBusy = useLocalDevStore((s) => s.tlsBusy);
  const loadTlsStatus = useLocalDevStore((s) => s.loadTlsStatus);
  const ensureTlsCa = useLocalDevStore((s) => s.ensureTlsCa);
  const trustTlsCa = useLocalDevStore((s) => s.trustTlsCa);
  const loadError = useLocalDevStore((s) => s.loadErrors.tls);

  const [trustOpen, setTrustOpen] = useState(false);
  const [trustPreview, setTrustPreview] = useState<TrustCaResult | null>(null);

  useEffect(() => {
    void loadTlsStatus();
  }, [loadTlsStatus]);

  const status = tlsStatus;
  const caExists = status?.ca_exists ?? false;
  const caTrusted = status?.ca_trusted ?? false;

  const openTrustDialog = async () => {
    // Preview the argv so the user can see exactly what the admin prompt will
    // run. `run=false` keeps `cfg!(test)` happy and never shells out.
    const preview = await trustTlsCa({ run: false });
    if (preview) {
      setTrustPreview(preview);
      setTrustOpen(true);
    }
  };

  return (
    <Section
      title="HTTPS"
      description="Badami makes its own certificates for your sites. Trust its certificate authority once, and https sites open without warnings. The key never leaves this Mac."
      actions={
        status && (
          <Button size="sm" variant="ghost" disabled={tlsBusy} onClick={() => void loadTlsStatus()}>
            Refresh
          </Button>
        )
      }
    >
      {loadError &&
        (status ? (
          <LoadErrorNote
            title="Couldn't refresh the certificate status"
            error={loadError}
            onRetry={() => void loadTlsStatus()}
          />
        ) : (
          <ErrorState
            compact
            title="Couldn't read the certificate status"
            error={loadError}
            onRetry={() => void loadTlsStatus()}
          />
        ))}
      {!status && !loadError && <LoadingState compact label="Checking certificates" />}

      {status && (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            <Fact
              ok={caExists ? true : null}
              title={caExists ? "Certificate authority created" : "No certificate authority yet"}
              detail={status.ca_cert_path ? shortPath(status.ca_cert_path) : "Create it to use HTTPS"}
            />
            <Fact
              ok={caTrusted ? true : null}
              title={caTrusted ? "Trusted by this Mac" : "Not trusted yet"}
              detail={caTrusted ? "Saved in the System keychain" : "Browsers warn on https sites until then"}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!caTrusted && (
              <Button loading={tlsBusy} onClick={() => void openTrustDialog()}>
                <Lock />
                {tlsBusy ? "Working on it" : "Trust it"}
              </Button>
            )}
            <Button variant="outline" disabled={tlsBusy} onClick={() => void ensureTlsCa()}>
              <ShieldCheck />
              {caExists ? "Check it" : "Create it"}
            </Button>
          </div>
          {!caTrusted && (
            <Hint>macOS asks for your password once. You see the exact command before it runs.</Hint>
          )}

          {status.secured_sites.length > 0 && (
            <div>
              <h3 className="mb-1.5 text-[13px] font-semibold">
                Sites with HTTPS ({status.secured_sites.length})
              </h3>
              <ul className="space-y-1.5">
                {status.secured_sites.map((site) => (
                  <li key={`${site.name}.${site.tld}`} className="flex items-center gap-2 text-[13px]">
                    <ShieldCheck className="size-4 shrink-0 text-success-ink" aria-hidden />
                    <span className="shrink-0 font-medium">
                      {site.name}.{site.tld}
                    </span>
                    <span
                      className="ml-auto truncate font-mono text-xs text-muted-foreground"
                      title={site.cert_path}
                    >
                      {shortPath(site.cert_path)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {status.notes.length > 0 && (
            <ul className="list-inside list-disc text-xs text-muted-foreground">
              {status.notes.slice(0, 4).map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          )}
        </>
      )}

      <AlertDialog
        open={trustOpen}
        onOpenChange={(open) => {
          if (!open) {
            setTrustOpen(false);
            setTrustPreview(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Trust Badami&apos;s certificate authority?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="min-w-0 space-y-2.5 text-sm">
                <p>macOS asks for your administrator password once, then runs this command:</p>
                {trustPreview?.step && <CodeBlock>{trustPreview.step}</CodeBlock>}
                <p className="text-xs break-all">
                  Certificate: {trustPreview?.ca_cert_path ?? status?.ca_cert_path ?? "not created yet"}
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={tlsBusy}
              onClick={() => {
                setTrustOpen(false);
                setTrustPreview(null);
                void trustTlsCa({ run: true });
              }}
            >
              Trust it
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Section>
  );
}
