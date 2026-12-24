import { Link } from "react-router-dom";
import { ThemeToggle } from "@/components/switchTheme";

export function SiteHeader({ eventTitle }: { eventTitle?: string }) {
  return (
    <header className="site-header">
      <div className={eventTitle === undefined ? "header-inner" : "header-inner board-header"}>
        <Link className="brand" to="/">
          <span className="brand-mark" aria-hidden="true"><i /></span>
          <span>Some Time Next Week?</span>
        </Link>
        {eventTitle === undefined ? (
          <nav className="section-nav" aria-label="On this page">
            <a href="#scheduler">Scheduler</a>
            <a href="#faq">FAQ</a>
          </nav>
        ) : <span className="board-title">{eventTitle}</span>}
        <div className="header-actions">
          <a className="more-by-me" href="https://naiflohani.com">More By Me</a>
          <button type="button" id="report-bug" aria-label="Report a bug" aria-haspopup="dialog" aria-keyshortcuts="Control+Shift+. Meta+Shift+." title="Report a bug (Ctrl / ⌘ + Shift + .)" className="more-by-me"><span>Report a </span>bug</button>
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
