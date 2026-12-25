import { ApiWorkspace, HistoryButton } from "./ApiWorkspace";

export function ProjectApiPanel({ projectId }: { projectId: string }) {
  return (
    <ApiWorkspace
      projectId={projectId}
      header={
        <div className="flex shrink-0 items-center justify-end border-b border-border/30 px-3 py-1">
          <HistoryButton />
        </div>
      }
    />
  );
}
