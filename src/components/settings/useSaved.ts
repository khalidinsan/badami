import { useFlash } from "@/components/ui/motion";

/** For the short "Saved" beside a control. Call `markSaved` once it is stored. */
export function useSaved() {
  const [saved, markSaved] = useFlash();
  return { saved, markSaved };
}
