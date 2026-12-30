import { createFileRoute } from "@tanstack/react-router";
import { Download, ExternalLink, UserRound } from "lucide-react";
import { SettingsRow, SettingsSection } from "@/components/settings/SettingsSection";
import { AppLogo } from "@/components/ui/app-logo";
import { Button } from "@/components/ui/button";
import { HeroCard, PageHeader } from "@/components/ui/page-header";
import { UpdateChecker } from "@/components/updater/UpdateChecker";
import { useAppVersion } from "@/components/updater/useAppVersion";

export const Route = createFileRoute("/about/")({
  component: () => null,
});

const LINKS = [
  { label: "GitHub", url: "https://github.com/khalidinsan" },
  { label: "Instagram", url: "https://instagram.com/khalidinsan" },
];

export function AboutPage() {
  const version = useAppVersion();

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="About" />
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-1 pb-24">
        <div className="max-w-[720px] space-y-4">
          <HeroCard
            art={<AppLogo tileClassName="size-24" />}
            title="Badami"
            description={
              <>
                {version && <p className="font-medium text-foreground">Version {version}</p>}
                <p>
                  Tasks, planning, notes, server management, credentials, and REST API tools in one
                  place.
                </p>
              </>
            }
          />

          <SettingsSection title="Updates" icon={Download}>
            <UpdateChecker />
          </SettingsSection>

          <SettingsSection title="Made by" icon={UserRound}>
            <SettingsRow label="Khalid" desc="Find me here">
              <div className="flex flex-wrap justify-end gap-2">
                {LINKS.map(({ label, url }) => (
                  <Button key={url} asChild size="sm" variant="secondary">
                    <a href={url} target="_blank" rel="noopener noreferrer">
                      <ExternalLink />
                      {label}
                    </a>
                  </Button>
                ))}
              </div>
            </SettingsRow>
          </SettingsSection>
        </div>
      </div>
    </div>
  );
}
