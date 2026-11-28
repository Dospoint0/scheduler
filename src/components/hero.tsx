import { MAX_CONCURRENT } from "@/lib/session";

export function Hero() {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone?.replace(/_/g, " ");
  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="hero-content">
        <p className="hero-kicker"><span />Live group scheduling<span /></p>
        <h1 id="hero-title">
          <span>Time is important;</span>{" "}
          <strong>Use the fastest<br /> scheduler ever.</strong>
        </h1>
        <div className="hero-action">
          <p>Share a link and find a time<br className="desktop-break" /> that works for everyone.</p>
          <a className="hero-cta" href="#scheduler">Create an event</a>
        </div>
      </div>
      <div className="hero-meta">
        <span>Your time zone <b>{timezone || "Local"}</b></span>
        <span>Up to <b>{MAX_CONCURRENT}</b> participants</span>
      </div>
    </section>
  );
}
