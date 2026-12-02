import { useEffect, useRef, type MouseEvent } from "react";
import { MAX_CONCURRENT } from "@/lib/session";
import { scrollToSection } from "@/lib/scroll";

export function Hero() {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone?.replace(/_/g, " ");
  const cancelScroll = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelScroll.current?.(), []);

  function openScheduler(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const section = document.getElementById("scheduler");
    if (!section) return;
    event.preventDefault();
    cancelScroll.current?.();
    if (location.hash !== "#scheduler") history.pushState(history.state, "", "#scheduler");
    cancelScroll.current = scrollToSection(section);
  }

  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="hero-content">
        <p className="hero-kicker"><span />Live group scheduling<span /></p>
        <h1 id="hero-title">
          <span>Time goes by fast;</span>{" "}
          <strong>Use the fastest<br /> scheduler ever.</strong>
        </h1>
        <div className="hero-action">
          <p>Share a link and find a time<br className="desktop-break" /> that works for everyone.</p>
          <a className="hero-cta" href="#scheduler" onClick={openScheduler}>Create an event</a>
        </div>
      </div>
      <div className="hero-meta">
        <span>Your time zone <b>{timezone || "Local"}</b></span>
        <span>Up to <b>{MAX_CONCURRENT}</b> participants</span>
      </div>
    </section>
  );
}
