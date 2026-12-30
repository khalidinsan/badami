/**
 * As a `ref` on something that scrolls: sets `data-more-above` and `data-more-below`
 * while there is more in that direction. Its content has to be one child.
 */
export function watchScrollEdges(node: HTMLElement | null) {
  if (!node) return;
  const update = () => {
    node.toggleAttribute("data-more-above", node.scrollTop > 1);
    node.toggleAttribute("data-more-below", node.scrollHeight - node.clientHeight - node.scrollTop > 1);
  };
  update();
  node.addEventListener("scroll", update, { passive: true });
  const sizes = new ResizeObserver(update);
  sizes.observe(node);
  if (node.firstElementChild) sizes.observe(node.firstElementChild);
  return () => {
    node.removeEventListener("scroll", update);
    sizes.disconnect();
  };
}
