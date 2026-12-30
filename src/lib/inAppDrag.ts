/**
 * HTML drag and drop inside the app.
 *
 * Tauri handles every native drag over the window, because that is how files
 * from the desktop arrive with their paths. On macOS and Windows a page then
 * never gets `dragover` and `drop`, also not for its own elements: those can be
 * picked up, but not dropped. Turning Tauri's handler off (`dragDropEnabled`)
 * would lose the files.
 *
 * So when something with `draggable` is dragged, this cancels the native drag,
 * follows the pointer, and sends the same events. Pages and libraries keep using
 * the normal API.
 */

const EDGE_PX = 40;

export function installInAppDrag() {
  window.addEventListener(
    "dragstart",
    (event) => {
      if (!event.isTrusted) return;
      const node = event.target instanceof Element ? event.target : (event.target as Node | null)?.parentElement;
      // Selected text, links, and images stay with the browser.
      const source = node?.closest<HTMLElement>('[draggable="true"]');
      if (!source) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      follow(source, event);
    },
    true,
  );
}

/** Run one drag, from its start to the drop. */
function follow(source: HTMLElement, start: DragEvent) {
  const data = new DataTransfer();
  const box = source.getBoundingClientRect();
  let image = { element: source as Element, x: start.clientX - box.left, y: start.clientY - box.top };
  data.setDragImage = (element, x, y) => void (image = { element, x, y });

  let at = { clientX: start.clientX, clientY: start.clientY };
  let over: Element | null = null;
  /** The element under the pointer takes the drop. */
  let accepted = false;
  let frame = 0;

  const send = (type: string, target: Element, relatedTarget: Element | null = null) =>
    // False when it was handled with `preventDefault`
    !target.dispatchEvent(
      new DragEvent(type, {
        bubbles: true,
        composed: true,
        cancelable: type !== "dragleave" && type !== "dragend",
        ...at,
        dataTransfer: data,
        relatedTarget,
      }),
    );

  if (send("dragstart", source)) return;
  const ghost = showGhost(image.element);

  const update = () => {
    ghost.style.transform = `translate(${at.clientX - image.x}px, ${at.clientY - image.y}px)`;
    const target = document.elementFromPoint(at.clientX, at.clientY);
    if (target !== over) {
      const left = over;
      over = target;
      if (target) send("dragenter", target, left);
      if (left?.isConnected) send("dragleave", left, target);
    }
    accepted = over !== null && send("dragover", over);
    document.documentElement.style.cursor = accepted ? "grabbing" : "no-drop";
  };

  const scroll = () => {
    if (scrollAtEdge(over, at.clientY)) update();
    frame = requestAnimationFrame(scroll);
  };

  const end = (drop: boolean) => {
    document.body.style.webkitUserSelect = "";
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("pointerup", onUp, true);
    window.removeEventListener("pointercancel", onCancel, true);
    window.removeEventListener("blur", onCancel);
    window.removeEventListener("keydown", onKey, true);
    cancelAnimationFrame(frame);
    ghost.remove();
    document.documentElement.style.cursor = "";

    const dropped = drop && accepted;
    if (over?.isConnected) send(dropped ? "drop" : "dragleave", over);
    data.dropEffect = dropped ? "move" : "none";
    // The source can be gone, as when its list has changed.
    send("dragend", source.isConnected ? source : document.body);
  };

  const onMove = (e: PointerEvent) => {
    at = { clientX: e.clientX, clientY: e.clientY };
    update();
  };
  const onUp = (e: PointerEvent) => {
    onMove(e);
    // Letting go over the source is not a click on it.
    const swallow = (click: MouseEvent) => {
      click.preventDefault();
      click.stopImmediatePropagation();
    };
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, true), 0);
    end(true);
  };
  const onCancel = () => end(false);
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopImmediatePropagation();
    end(false);
  };

  // Without its own drag, the browser selects the text that the pointer passes.
  // WebKit only knows the prefixed name.
  document.body.style.webkitUserSelect = "none";
  window.addEventListener("pointermove", onMove, true);
  window.addEventListener("pointerup", onUp, true);
  window.addEventListener("pointercancel", onCancel, true);
  window.addEventListener("blur", onCancel);
  window.addEventListener("keydown", onKey, true);
  update();
  frame = requestAnimationFrame(scroll);
}

/** A copy of the element that follows the pointer */
function showGhost(element: Element): HTMLElement {
  const { width } = element.getBoundingClientRect();
  const copy = element.cloneNode(true) as HTMLElement;
  copy.removeAttribute("id");
  Object.assign(copy.style, { position: "static", width: `${width}px`, margin: "0", opacity: "1" });
  const ghost = document.createElement("div");
  ghost.setAttribute("aria-hidden", "true");
  Object.assign(ghost.style, {
    position: "fixed",
    top: "0",
    left: "0",
    zIndex: "100",
    maxWidth: "480px",
    opacity: "0.95",
    filter: "drop-shadow(0 6px 16px rgb(10 25 70 / 0.2))",
    pointerEvents: "none",
  });
  ghost.append(copy);
  document.body.append(ghost);
  return ghost;
}

/** Scroll the list under the pointer when it is near the top or bottom. True when it moved. */
function scrollAtEdge(from: Element | null, y: number): boolean {
  for (let el = from; el && el !== document.body; el = el.parentElement) {
    if (el.scrollHeight <= el.clientHeight || !/auto|scroll/.test(getComputedStyle(el).overflowY)) continue;
    const { top, bottom } = el.getBoundingClientRect();
    const by = y < top + EDGE_PX ? y - top - EDGE_PX : y > bottom - EDGE_PX ? y - bottom + EDGE_PX : 0;
    if (by === 0) continue;
    const before = el.scrollTop;
    el.scrollTop += Math.max(-EDGE_PX, Math.min(EDGE_PX, by)) / 4;
    if (el.scrollTop !== before) return true;
  }
  return false;
}
