import { Button } from "@/components/ui/button";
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
  const refreshStatus = useLocalDevStore((s) => s.refreshStatus);
  const setTab = useLocalDevStore((s) => s.setTab);

  if (!hasServices) {
    if (loading) return <LoadingState label="Looking for services" />;
    if (error) {
      return <ErrorState title="Couldn't load the services" error={error} onRetry={() => void refreshStatus()} />;
    }
    return (
      <EmptyState
        art="localdev"
        title="No services yet"
        description="Add nginx, PHP, or a database to run your sites on this Mac."
        action={
          <div className="flex gap-2">
            <Button onClick={() => setTab("settings")}>Add a version</Button>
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
        {error && (
          <LoadErrorNote
            title="Couldn't refresh the status. What you see may be out of date."
            error={error}
            onRetry={() => void refreshStatus()}
          />
        )}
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
