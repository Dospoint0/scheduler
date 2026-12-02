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

export function scrollToSection(section: HTMLElement) {
  const from = window.scrollY;
  const margin = Number.parseFloat(getComputedStyle(section).scrollMarginTop) || 0;
  const destination = Math.max(0, section.getBoundingClientRect().top + from - margin);
  const duration = 1500;
  const listeners = new AbortController();
  const options = { passive: true, signal: listeners.signal };
  let frame = 0;
  let start: number | undefined;

  function cancel() {
    cancelAnimationFrame(frame);
    listeners.abort();
  }

  function animate(now: number) {
    start ??= now;
    const progress = Math.min(1, (now - start) / duration);
    const eased = (1 - Math.cos(Math.PI * progress)) / 2;
    window.scrollTo({ top: from + (destination - from) * eased, behavior: "instant" });
    if (progress < 1) {
      frame = requestAnimationFrame(animate);
    } else {
      cancel();
      section.focus({ preventScroll: true });
    }
  }

  window.addEventListener("wheel", cancel, options);
  window.addEventListener("pointerdown", cancel, options);
  window.addEventListener("keydown", cancel, options);
  window.addEventListener("popstate", cancel, options);
  frame = requestAnimationFrame(animate);
  return cancel;
}
