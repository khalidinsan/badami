import { isTyping } from "@/components/tasks/useTaskKeys";

const OPEN_LAYERS = "[role=dialog][data-state=open], [role=alertdialog][data-state=open], [role=menu][data-state=open]";

/** Whether keys and pastes belong to a field, or to something that is open over the page */
export const isBusy = (target: EventTarget | null): boolean =>
  (target instanceof HTMLElement && isTyping(target)) || document.querySelector(OPEN_LAYERS) !== null;
