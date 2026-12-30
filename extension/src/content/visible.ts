import { all, parentOf } from "./fields";

/** Set by the build. */
declare const FIREFOX: boolean;

/** Decides if a person can see a field. A page can hide a field on purpose and wait for a password in it. */

const SMALLEST = { width: 14, height: 8 };
const SEE_THROUGH = 0.2;

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const alphaOf = (color: string) => {
  if (color === "transparent") return 0;
  const alpha = /[,/]\s*([\d.]+)(%?)\s*\)$/.exec(color);
  if (!alpha || !(color.includes("/") || color.startsWith("rgba") || color.startsWith("hsla"))) return 1;
  return Number(alpha[1]) / (alpha[2] ? 100 : 1);
};

function filterOpacity(filter: string): number {
  const opacity = /opacity\(([\d.]+)(%?)\)/.exec(filter);
  return opacity ? Number(opacity[1]) / (opacity[2] ? 100 : 1) : 1;
}

const bigEnough = (box: Box) => box.right - box.left >= SMALLEST.width && box.bottom - box.top >= SMALLEST.height;

const overlap = (a: Box, b: Box): Box => ({
  left: Math.max(a.left, b.left),
  top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right),
  bottom: Math.min(a.bottom, b.bottom),
});

/** Size, opacity, and every ancestor that cuts it off. True if it is on the page, maybe after scrolling. */
function drawn(el: Element): boolean {
  const view = el.ownerDocument.defaultView;
  if (!view || !el.isConnected) return false;
  if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true })) return false;

  const { left: x, top: y, right, bottom } = el.getBoundingClientRect();
  let box: Box = { left: x, top: y, right, bottom };
  if (!bigEnough(box)) return false;

  const page = el.ownerDocument.scrollingElement ?? el.ownerDocument.documentElement;
  let opacity = 1;
  let fixed = false;
  // An absolute element is only cut off by ancestors from its positioned one on.
  let skipping = false;
  for (let up: Element | null = el; up; up = parentOf(up)) {
    if (up.getAttribute("aria-hidden") === "true" || (up as HTMLElement).inert) return false;
    const style = view.getComputedStyle(up);
    opacity *= Number(style.opacity) * filterOpacity(style.filter);
    if (opacity < SEE_THROUGH) return false;
    const contains = style.position !== "static" || style.transform !== "none" || style.filter !== "none" || style.contain !== "none";
    if (up !== el && !fixed && up !== page && up.localName !== "body" && (!skipping || contains)) {
      if (style.overflowX !== "visible" || style.overflowY !== "visible") {
        const frame = up.getBoundingClientRect();
        const scrollsX = /auto|scroll/.test(style.overflowX) && up.scrollWidth > up.clientWidth;
        const scrollsY = /auto|scroll/.test(style.overflowY) && up.scrollHeight > up.clientHeight;
        // A list that scrolls can bring the field into its frame, if the field lies in what it scrolls.
        if (scrollsX && box.right - frame.left + up.scrollLeft > 0 && box.left - frame.left + up.scrollLeft < up.scrollWidth) {
          const width = Math.min(box.right - box.left, frame.right - frame.left);
          const left = Math.min(Math.max(box.left, frame.left), frame.right - width);
          box = { ...box, left, right: left + width };
        }
        if (scrollsY && box.bottom - frame.top + up.scrollTop > 0 && box.top - frame.top + up.scrollTop < up.scrollHeight) {
          const height = Math.min(box.bottom - box.top, frame.bottom - frame.top);
          const top = Math.min(Math.max(box.top, frame.top), frame.bottom - height);
          box = { ...box, top, bottom: top + height };
        }
        box = overlap(box, frame);
        if (!bigEnough(box)) return false;
      }
    }
    if (contains) skipping = false;
    if (style.position === "fixed") fixed = true;
    else if (style.position === "absolute") skipping = true;
  }

  if (fixed) return bigEnough(overlap(box, { left: 0, top: 0, right: view.innerWidth, bottom: view.innerHeight }));
  const spare = Math.max(0, page.scrollWidth - page.clientWidth);
  const rtl = view.getComputedStyle(page).direction === "rtl";
  const left = box.left + view.scrollX;
  const top = box.top + view.scrollY;
  return bigEnough(
    overlap(
      { left, top, right: left + (box.right - box.left), bottom: top + (box.bottom - box.top) },
      {
        left: rtl ? -spare : 0,
        top: 0,
        right: view.innerWidth + (rtl ? 0 : spare),
        bottom: Math.max(page.scrollHeight, view.innerHeight),
      },
    ),
  );
}

const REPLACED = new Set(["img", "picture", "video", "canvas", "iframe", "object", "embed"]);

function paints(el: Element): boolean {
  const view = el.ownerDocument.defaultView!;
  const style = view.getComputedStyle(el);
  if (Number(style.opacity) < SEE_THROUGH) return false;
  if (REPLACED.has(el.localName)) return true;
  return [style, view.getComputedStyle(el, "::before"), view.getComputedStyle(el, "::after")].some(
    (part, index) =>
      (index === 0 || (part.content !== "none" && part.content !== "normal")) &&
      Number(part.opacity) >= SEE_THROUGH &&
      (alphaOf(part.backgroundColor) > 0.5 || part.backgroundImage !== "none" || (part.backdropFilter ?? "none") !== "none"),
  );
}

/** True if nothing is painted over this point of the element, at every level of web components. */
function clearAt(el: Element, x: number, y: number): boolean {
  let target: Element = el;
  for (;;) {
    const root = target.getRootNode() as Document | ShadowRoot;
    const stack = root.elementsFromPoint(x, y);
    const at = stack.indexOf(target);
    if (at < 0) return false;
    if (stack.slice(0, at).some((over) => !over.contains(target) && !target.contains(over) && paints(over))) return false;
    if (!(root instanceof ShadowRoot)) return true;
    target = root.host;
  }
}

/** Layers can let the mouse through and still cover the field, so the test makes them catch it for a moment. */
function withSolidLayers<T>(doc: Document, test: () => T): T {
  // A copy: the list itself is live, so putting it back would keep the added sheet in the page for good.
  const before = [...doc.adoptedStyleSheets];
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync("*{pointer-events:auto!important}");
    doc.adoptedStyleSheets = [...before, sheet];
  } catch {
    // The page can't be styled, so layers that let the mouse through stay unseen.
    return test();
  }
  try {
    return test();
  } finally {
    doc.adoptedStyleSheets = before;
  }
}

function covered(el: Element): boolean {
  const view = el.ownerDocument.defaultView!;
  const box = el.getBoundingClientRect();
  const width = box.width;
  const height = box.height;
  const points = [
    [0.5, 0.5],
    [0.25, 0.5],
    [0.75, 0.5],
    [0.5, 0.25],
    [0.5, 0.75],
  ].map(([x, y]) => [box.left + width * x, box.top + height * y]);
  const inView = points.filter(([x, y]) => x >= 0 && y >= 0 && x < view.innerWidth && y < view.innerHeight);
  // Below the fold. It is looked at again after scrolling, right before filling.
  if (inView.length < 3) return false;
  return withSolidLayers(el.ownerDocument, () => inView.filter(([x, y]) => clearAt(el, x, y)).length < 3);
}

/** Any field that a person could see and type in, here or after scrolling the page. */
export function usable(input: HTMLInputElement): boolean {
  return !input.matches(":disabled") && !input.readOnly && shown(input);
}

/** Brings the field on screen, if it is not there, so that what covers it can be seen. */
export function bringIntoView(input: HTMLInputElement) {
  const box = input.getBoundingClientRect();
  const view = input.ownerDocument.defaultView!;
  if (box.top >= 0 && box.left >= 0 && box.bottom <= view.innerHeight && box.right <= view.innerWidth) return;
  input.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
}

const shown = (el: Element) => drawn(el) && !covered(el);

/** The same questions for the frame this document sits in. */
export async function frameVisible(input: HTMLInputElement): Promise<boolean> {
  if (window === window.parent) return true;
  // Firefox can't tell if a frame is really seen, so the pages around it are asked.
  if (FIREFOX) return (await chrome.runtime.sendMessage({ type: "seen" })) === true;
  let view: Window = window;
  while (view !== view.parent) {
    let holder: Element | null = null;
    try {
      holder = view.frameElement;
    } catch {
      // A page of another site holds this frame.
    }
    if (!holder) return seenByBrowser(input);
    if (!shown(holder)) return false;
    view = view.parent;
  }
  return true;
}

/** Firefox only: is this frame on this page, and can a person see it? Null if it is not here. */
export function showsFrame(frameId: number): boolean | null {
  const { getFrameId } = chrome.runtime as typeof chrome.runtime & { getFrameId(el: Element): number };
  const holder = all(HTMLIFrameElement).find((frame) => getFrameId(frame) === frameId);
  return holder ? shown(holder) : null;
}

/** The page around belongs to another site, so only the browser can tell if it hides this frame. */
function seenByBrowser(input: HTMLInputElement): Promise<boolean> {
  return new Promise((resolve) => {
    const options: IntersectionObserverInit & { trackVisibility?: boolean; delay?: number } = {
      threshold: 0.5,
      trackVisibility: true,
      delay: 100,
    };
    const done = (seen: boolean) => {
      observer.disconnect();
      clearTimeout(timer);
      resolve(seen);
    };
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1] as IntersectionObserverEntry & { isVisible?: boolean };
      if (entry.isIntersecting && entry.isVisible !== false) done(true);
    }, options);
    const timer = setTimeout(() => done(false), 700);
    observer.observe(input);
  });
}
