/** A click on a toast is not a click outside: it must not close what is open. */
export function fromToast(event: { detail: { originalEvent: Event } }) {
  const target = event.detail.originalEvent.target;
  return target instanceof Element && target.closest('[data-slot="toaster"]') !== null;
}
