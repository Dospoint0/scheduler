import { useEffect, useRef, type CSSProperties } from "react";
import background from "@/assets/photos/background.jpg";
import { observePageScroll } from "@/lib/scroll";

// The opaque part of a dot reaches the corner of its 24px tile at this radius.
const FULL_RADIUS = 12 * Math.SQRT2 + 1;

export function ScrollBackground() {
  const gridRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;

    const scroll = observePageScroll(reducedMotion => {
      const page = document.scrollingElement ?? document.documentElement;
      const viewport = page.clientHeight;
      const end = Math.min(viewport, page.scrollHeight - viewport);
      const start = Math.min(32, end / 4);
      const progress = end > 0 ? Math.max(0, Math.min(1, (page.scrollTop - start) / (end - start))) : 0;
      const eased = reducedMotion ? Number(progress === 1) : progress * progress * (3 - 2 * progress);
      grid.style.setProperty("--dot-radius", `${FULL_RADIUS * eased}px`);
    });

    return scroll.disconnect;
  }, []);

  return (
    <div className="scroll-background" aria-hidden="true" style={{ "--landing-photo": `url(${background})` } as CSSProperties}>
      <div className="scroll-background-grid" ref={gridRef} />
    </div>
  );
}
