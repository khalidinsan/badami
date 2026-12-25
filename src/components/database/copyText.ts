import { toast } from "sonner";
import { toastError } from "@/lib/errors";

export async function copyText(text: string, message: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(message);
  } catch (err) {
    toastError("Couldn't copy", err);
  }
}
