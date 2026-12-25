import { createFileRoute } from "@tanstack/react-router";

// The root opens the active tab from here.
export const Route = createFileRoute("/")({
  component: () => null,
});
