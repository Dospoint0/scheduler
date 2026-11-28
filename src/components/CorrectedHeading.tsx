import { useEffect, useRef } from "react";
import { observePageScroll } from "@/lib/scroll";

export function CorrectedHeading() {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const heading = ref.current;
    if (!heading) return;
    const scroll = observePageScroll(reducedMotion => {
      // The letter lands as the phrase travels from the lower edge towards mid-screen.
      const height = document.documentElement.clientHeight;
      const top = heading.getBoundingClientRect().top;
      const progress = Math.max(0, Math.min(1, (height * 0.88 - top) / (height * 0.38)));
      heading.style.setProperty("--letter-delay", `${reducedMotion ? -1 : -progress}s`);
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
