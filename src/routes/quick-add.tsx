import { createFileRoute } from "@tanstack/react-router";
import { QuickAddPage } from "@/components/quick-add/QuickAddPage";

export const Route = createFileRoute("/quick-add")({
  component: QuickAddPage,
});
