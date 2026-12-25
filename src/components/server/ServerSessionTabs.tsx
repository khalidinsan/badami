import { useState } from "react";
import {
  ArrowLeft,
  X,
  Plus,
  Terminal,
  FolderOpen,
  Code2,
  Loader2,
  Server,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { SshTerminal } from "./SshTerminal";
import { FileManager } from "./FileManager";
import { RemoteIDE } from "./ide";
import type { ServerCredentialRow } from "@/types/db";
import type { SshConnectionStatus } from "@/hooks/useSshSession";
import { useServerSessionStore, type SessionType } from "@/stores/serverSessionStore";
import { useServerStore } from "@/stores/serverStore";

export function ServerSessionTabs() {
  const servers = useServerStore((s) => s.servers);
  const { tabs, activeTabId, addTab, closeTab, setActiveTab, setStatus, setVisible } =
    useServerSessionStore();
  const [addPopoverOpen, setAddPopoverOpen] = useState(false);

  const addFromPopover = (server: ServerCredentialRow, type: SessionType) => {
    addTab(server, type);
    setAddPopoverOpen(false);
  };

  const StatusDot = ({ status }: { status: SshConnectionStatus }) => {
    if (status === "connected")
      return <span className="h-1.5 w-1.5 rounded-full bg-green-500" />;
    if (status === "connecting" || status === "reconnecting")
      return <Loader2 className="h-2.5 w-2.5 animate-spin text-yellow-500" />;
    return <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/30" />;
  };

  return (
    <div className="flex h-full flex-col">
      {/* Tab bar */}
      <div className="flex items-center border-b border-border/40 bg-card/50">
        {/* Back button */}
        <button
          onClick={() => setVisible(false)}
          title="Back to the server list. Sessions stay connected."
          className="flex items-center gap-1.5 border-r border-border/30 px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted/50 hover:text-foreground transition-colors"
        >
          <ArrowLeft className="h-3 w-3" />
          Servers
        </button>

        {/* Tabs */}
        <div className="flex flex-1 items-center overflow-x-auto">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                "group flex items-center gap-1.5 border-r border-border/30 px-3 py-1.5 text-xs transition-colors",
                activeTabId === tab.id
                  ? "bg-background text-foreground"
                  : "text-muted-foreground hover:bg-background/50 hover:text-foreground",
              )}
            >
              <StatusDot status={tab.status} />
              {tab.type === "terminal" ? (
                <Terminal className="h-3 w-3 shrink-0" />
              ) : tab.type === "ide" ? (
                <Code2 className="h-3 w-3 shrink-0" />
              ) : (
                <FolderOpen className="h-3 w-3 shrink-0" />
              )}
              <span className="max-w-[120px] truncate">{tab.server.name}</span>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(tab.id);
                }}
                className="ml-1 rounded p-0.5 opacity-0 transition-opacity hover:bg-muted group-hover:opacity-100"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </button>
          ))}
        </div>

        {/* Add tab */}
        <div className="flex items-center px-2">
          <Popover open={addPopoverOpen} onOpenChange={setAddPopoverOpen}>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="icon" className="h-6 w-6">
                <Plus className="h-3 w-3" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-64 p-2">
              <p className="mb-2 px-2 text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
                Open Session
              </p>
              {servers.length === 0 ? (
                <p className="px-2 py-3 text-xs text-muted-foreground">
                  No servers available
                </p>
              ) : (
                <div className="space-y-1">
                  {servers.map((s) => (
                    <div
                      key={s.id}
                      className="flex items-center justify-between rounded-md px-2 py-1.5 hover:bg-muted/50"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Server
                          className="h-3.5 w-3.5 shrink-0"
                          style={{ color: s.color ?? "#6b7280" }}
                        />
                        <span className="truncate text-xs font-medium">
                          {s.name}
                        </span>
                      </div>
                      <div className="flex items-center gap-1 shrink-0 ml-2">
                        {s.protocol === "ssh" && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-6 gap-1 px-1.5 text-[10px]"
                            onClick={() => addFromPopover(s, "terminal")}
                          >
                            <Terminal className="h-3 w-3" />
                            SSH
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 gap-1 px-1.5 text-[10px]"
                          onClick={() => addFromPopover(s, "files")}
                        >
                          <FolderOpen className="h-3 w-3" />
                          Files
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 gap-1 px-1.5 text-[10px]"
                          onClick={() => addFromPopover(s, "ide")}
                        >
                          <Code2 className="h-3 w-3" />
                          IDE
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </PopoverContent>
          </Popover>
        </div>
      </div>

      {/* Content panels */}
      <div className="relative flex-1 overflow-hidden">
        {tabs.map((tab) => (
          <div
            key={tab.id}
            className={cn(
              "absolute inset-0",
              activeTabId === tab.id ? "visible z-10" : "invisible pointer-events-none z-0",
            )}
          >
            {tab.type === "terminal" ? (
              <SshTerminal
                server={tab.server}
                onStatusChange={(s) => setStatus(tab.id, s)}
                onOpenFileManager={() => addTab(tab.server, "files")}
                initialCdPath={tab.initialCdPath}
              />
            ) : tab.type === "ide" ? (
              <RemoteIDE server={tab.server} />
            ) : (
              <FileManager
                server={tab.server}
                onOpenTerminal={(path) => addTab(tab.server, "terminal", path)}
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
