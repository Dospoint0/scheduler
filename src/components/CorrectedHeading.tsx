import { useEffect, useRef } from "react";
import { observePageScroll } from "@/lib/scroll";

export function CorrectedHeading() {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const heading = ref.current;
    if (!heading) return;
    const scroll = observePageScroll(reducedMotion => {
      if (reducedMotion) return;
      const page = document.scrollingElement ?? document.documentElement;
      const remaining = page.scrollHeight - page.clientHeight - page.scrollTop;
      if (remaining <= 2) heading.dataset.landed = "true";
    });
    return scroll.disconnect;
  }, []);

  return (
    <p className="corrected-heading" ref={ref}>
      <span className="sr-only">Some time next week?</span>
      <span aria-hidden="true">
        S<span className="letter-slot"><span className="pressed-a">a</span><span className="falling-o">o</span></span>me time<br />next week?
      </span>
    </p>
  );
}
