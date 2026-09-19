import { useEffect, useRef } from "react";

export function CorrectedHeading() {
  const oRef = useRef<HTMLSpanElement>(null);
  const aRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      oRef.current?.classList.add("animate-o-fall");
      aRef.current?.classList.add("animate-a-press");
    }, 400);
    return () => clearTimeout(timer);
  }, []);

  return (
    <h1 className="text-5xl sm:text-6xl md:text-7xl font-bold tracking-tight text-foreground leading-none select-none">
      S
      <span className="relative inline-block">
        {/* "a" — the mistake, gets pressed down */}
        <span
          ref={aRef}
          aria-hidden="true"
          className="inline-block text-foreground transition-none"
        >
          a
        </span>
        {/* "o" — same size as heading, falls down onto the "a" */}
        <span
          ref={oRef}
          aria-hidden="true"
          className="absolute left-1/2 -translate-x-1/2 -top-[1em] font-bold text-primary pointer-events-none leading-none"
        >
          o
        </span>
      </span>
      me time next week?
    </h1>
  );
}
