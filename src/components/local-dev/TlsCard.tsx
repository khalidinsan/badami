import { useEffect, useState } from "react";
import { BadgeCheck, Lock, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFoot,
  DialogHead,
} from "@/components/ui/dialog";
import { RefreshIcon } from "@/components/ui/motion";
import { NoticeSlot } from "@/components/ui/notice";
import { Tip } from "@/components/ui/tooltip";
import { shortPath } from "@/components/local-dev/serviceView";
import { LoadErrorNote, LoadingLine } from "@/components/local-dev/LoadErrorNote";
import { CodeBlock, Fact, Section } from "@/components/local-dev/Section";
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

  const trustError = useLocalDevStore((s) => s.loadErrors.trust);
  const [refreshing, setRefreshing] = useState(false);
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
    }
  };

  const refresh = async () => {
    setRefreshing(true);
    await loadTlsStatus();
    setRefreshing(false);
  };

  return (
    <Section
      title="HTTPS"
      description="Badami makes its own certificates for your sites. Trust its certificate authority once, and https sites open without warnings. The key never leaves this Mac."
      actions={
        status && (
          <Tip label="Refresh">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Refresh the certificate status"
              disabled={tlsBusy || refreshing}
              onClick={() => void refresh()}
            >
              <RefreshIcon busy={refreshing} />
            </Button>
          </Tip>
        )
      }
    >
      {loadError && (
        <LoadErrorNote
          stale={!!status}
          title={status ? "Couldn't refresh the certificate status" : "Couldn't read the certificate status"}
          error={loadError}
          onRetry={() => void loadTlsStatus()}
        />
      )}
      {!status && !loadError && <LoadingLine>Checking certificates</LoadingLine>}

      {status && (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            <Fact
              ok={caExists ? true : null}
              title={caExists ? "Certificates created" : "No certificates yet"}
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
                {tlsBusy ? "Working on it" : "Trust certificates"}
              </Button>
            )}
            <Button variant="outline" disabled={tlsBusy} onClick={() => void ensureTlsCa()}>
              <ShieldCheck />
              {caExists ? "Check them" : "Create them"}
            </Button>
          </div>
          {!caTrusted && (
            <p className="text-xs text-muted-foreground">
              macOS asks for your password once. You see the exact command before it runs.
            </p>
          )}
          <NoticeSlot>
            {trustError && (
              <LoadErrorNote
                title="Couldn't prepare the certificate step"
                error={trustError}
                onRetry={() => void openTrustDialog()}
              />
            )}
          </NoticeSlot>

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

      {trustPreview && (
        <Dialog open onOpenChange={(open) => !open && setTrustPreview(null)}>
          <DialogContent size="lg">
            <DialogHead
              lead={BadgeCheck}
              title="Trust Badami's certificates?"
              description="macOS asks for your password once. Then https sites open without a warning."
            />
            <DialogBody>
              {trustPreview.step && (
                <>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <p className="text-xs font-medium text-ink-2">This command runs</p>
                    <CopyButton size="xs" text={trustPreview.step} label="Copy the command">
                      Copy
                    </CopyButton>
                  </div>
                  <CodeBlock>{trustPreview.step}</CodeBlock>
                </>
              )}
              <p className="mt-3 text-xs break-all text-muted-foreground">
                Certificate: {trustPreview.ca_cert_path ?? status?.ca_cert_path ?? "not created yet"}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">The key never leaves this Mac.</p>
            </DialogBody>
            <DialogFoot>
              <DialogClose asChild>
                <Button variant="ghost">Cancel</Button>
              </DialogClose>
              <Button
                disabled={tlsBusy}
                onClick={() => {
                  setTrustPreview(null);
                  void trustTlsCa({ run: true });
                }}
              >
                Trust certificates
              </Button>
            </DialogFoot>
          </DialogContent>
        </Dialog>
      )}
    </Section>
  );
}
