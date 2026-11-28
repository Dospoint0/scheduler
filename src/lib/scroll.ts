/** Measure again after layout changes, including an opened FAQ or a resized event board. */
export function observePageScroll(draw: (reducedMotion: boolean) => void) {
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let frame = 0;

  const refresh = () => {
    if (frame) return;
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      draw(motion.matches);
    });
  };

  const resize = new ResizeObserver(refresh);
  resize.observe(document.body);
  window.addEventListener("scroll", refresh, { passive: true });
  window.addEventListener("resize", refresh);
  window.addEventListener("pageshow", refresh);
  motion.addEventListener("change", refresh);
  refresh();

  return {
    refresh,
    disconnect() {
      resize.disconnect();
      window.removeEventListener("scroll", refresh);
      window.removeEventListener("resize", refresh);
      window.removeEventListener("pageshow", refresh);
      motion.removeEventListener("change", refresh);
      window.cancelAnimationFrame(frame);
    },
  };
}
