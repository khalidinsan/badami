import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NoticeSlot } from "@/components/ui/notice";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import { ConsoleCard } from "@/components/local-dev/ConsoleCard";
import { LoadErrorNote } from "@/components/local-dev/LoadErrorNote";
import { ServicesCard } from "@/components/local-dev/ServicesCard";
import { SitesCard } from "@/components/local-dev/SitesCard";
import { StackHero } from "@/components/local-dev/StackHero";
import { useLocalDevStore } from "@/stores/localDevStore";

/** `active`: on screen, so logs may be followed. */
export function ServicesPanel({ active }: { active: boolean }) {
  const hasServices = useLocalDevStore((s) => s.services.length > 0);
  const loading = useLocalDevStore((s) => s.loading);
  const error = useLocalDevStore((s) => s.error);
  const discoveryError = useLocalDevStore((s) => s.loadErrors.discovery);
  const discover = useLocalDevStore((s) => s.discover);
  const refreshStatus = useLocalDevStore((s) => s.refreshStatus);
  const setTab = useLocalDevStore((s) => s.setTab);

  if (!hasServices) {
    if (loading) return <LoadingState label="Looking for services" />;
    const failed = error ?? discoveryError;
    if (failed) {
      const retry = () => void Promise.all([refreshStatus(), discover()]);
      return <ErrorState title="Couldn't load the services" error={failed} onRetry={retry} />;
    }
    return (
      <EmptyState
        art="localdev"
        title="No services yet"
        description="Add nginx, PHP, or a database to run your sites on this Mac."
        action={
          <div className="flex gap-2">
            <Button onClick={() => setTab("settings")}>
              <Plus />
              Add version
            </Button>
            <Button variant="outline" onClick={() => void refreshStatus()}>
              Check again
            </Button>
          </div>
        }
      />
    );
  }

  return (
    <div className="h-full overflow-y-auto px-6 pt-1 pb-24">
      <div className="@container flex flex-col gap-4">
        <StackHero />
        <NoticeSlot>
          {error ? (
            <LoadErrorNote
              stale
              title="Couldn't refresh the status. What you see may be old."
              error={error}
              onRetry={() => void refreshStatus()}
            />
          ) : discoveryError ? (
            <LoadErrorNote
              stale
              title="Couldn't look up the installed programs"
              error={discoveryError}
              onRetry={() => void discover()}
            />
          ) : null}
        </NoticeSlot>
        {/* Two columns when there is room, else services, sites, console */}
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 @4xl:grid-cols-[minmax(0,1fr)_minmax(280px,360px)] @4xl:grid-rows-[auto_1fr]">
          <ServicesCard />
          <div className="min-w-0 @4xl:col-start-2 @4xl:row-span-2 @4xl:row-start-1">
            <SitesCard />
          </div>
          <ConsoleCard active={active} />
        </div>
      </div>
    </div>
  );
}
