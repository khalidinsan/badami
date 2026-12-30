import { ApiWorkspace } from "./ApiWorkspace";

export function ProjectApiPanel({ projectId }: { projectId: string }) {
  return <ApiWorkspace projectId={projectId} />;
}
