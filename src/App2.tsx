import { useEffect, useState } from "react";
import { Switch } from "@/components/ui/switch";
import { ScrollBackground } from "@/components/ScrollBackground";
import { useNavigate } from "react-router-dom";
import { useSpacetimeDB } from "spacetimedb/react";
import { SiteHeader } from "@/components/SiteHeader";
import { CorrectedHeading } from "@/components/CorrectedHeading";
import { Hero } from "@/components/hero";
import { DayPicker } from "@/components/DayPicker";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { newEventId } from "@/lib/eventId";
import { currentOffsetMinutes } from "@/lib/slots";
import { MembershipPanel, type MembershipStatus } from "@/components/MembershipPanel";
import { SERVICE_UNAVAILABLE_MESSAGE, isServiceUnavailable } from "@/lib/errors";
import type { DbConnection } from "@/module_bindings";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";

// ---------------------------------------------------------------------------
// Duration configuration
// ---------------------------------------------------------------------------

/** All valid durations expressed in minutes */
const DURATION_STEPS: number[] = (() => {
  const steps: number[] = [];

  // 1. Every 15 mins until 3 hours (180 mins)
  for (let m = 15; m <= 3 * 60; m += 15) {
    steps.push(m);
  }

  // 2. Every 30 mins from > 3 hours until 6 hours (360 mins)
  for (let m = 3 * 60 + 30; m <= 6 * 60; m += 30) {
    steps.push(m);
  }

  // 3. Every 1 hour from > 6 hours until 12 hours (720 mins)
  for (let m = 6 * 60 + 60; m <= 12 * 60; m += 60) {
    steps.push(m);
  }

  // 4. Every 3 hours from > 12 hours until 18 hours (1080 mins)
  for (let m = 12 * 60 + 3 * 60; m <= 18 * 60; m += 3 * 60) {
    steps.push(m);
  }

  // 5. Every 6 hours from > 18 hours until 24 hours (1440 mins)
  for (let m = 18 * 60 + 6 * 60; m <= 24 * 60; m += 6 * 60) {
    steps.push(m);
  }

  // 6. Every 12 hours from > 24 hours until 4 days (5760 mins)
  for (let m = 24 * 60 + 12 * 60; m <= 4 * 24 * 60; m += 12 * 60) {
    steps.push(m);
  }

  return steps;
})();

/**
 * The member sign-in card is hidden for now. Flip this to bring it back; a
 * browser that already signed in still sees its voice-credit toggle.
 */
const SHOW_MEMBER_SIGN_IN = false;

const MAX_SLIDER_INDEX = DURATION_STEPS.length - 1;
const DEFAULT_SLIDER_INDEX = 3; // 1 hour (index 3 → 60 min)

function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} minutes`;
  if (minutes % (24 * 60) === 0) {
    const days = minutes / (24 * 60);
    return days === 1 ? "1 day" : `${days} days`;
  }
  if (minutes >= 24 * 60) {
    const days = Math.floor(minutes / (24 * 60));
    const remainingHours = (minutes % (24 * 60)) / 60;
    if (remainingHours === 0) return days === 1 ? "1 day" : `${days} days`;
    const dayLabel = days === 1 ? "1 day" : `${days} days`;
    return `${dayLabel} ${remainingHours} hours`;
  }
  const hours = minutes / 60;
  return hours === 1 ? "1 hour" : `${hours} hours`;
}

// ---------------------------------------------------------------------------
// FAQ data
// ---------------------------------------------------------------------------

const FAQ_ITEMS = [
  {
    value: "what-is-this",
    question: "What is Some Time Next Week?",
    answer:
      "Some Time Next Week is a live scheduling tool built for small groups who need to coordinate recurring events — like weekly D&D sessions — without the usual back-and-forth. Create an event, share a link, and everyone marks when they're free. The board shows where your availability overlaps.",
  },
  {
    value: "why-spacetimedb",
    question: "Why is it built on SpacetimeDB?",
    answer:
      "SpacetimeDB lets us keep all scheduling state in a single database that every connected client subscribes to in real time. When a player updates their availability, every other participant sees the calendar update instantly — no polling, no page refreshes, no stale data.",
  },
  {
    value: "how-live-scheduling",
    question: "How does live scheduling actually work?",
    answer:
      "Once an event is created, participants open the shared link and click the times they’re available. SpacetimeDB reducers merge everyone's selections server-side and broadcast the updated heatmap to all open sessions simultaneously. The colours show where the group overlaps.",
  },
  {
    value: "accounts",
    question: "Do participants need accounts to respond?",
    answer:
      "No. Participants receive a direct link to the event and can mark their availability immediately. The organiser can create the event without signing up, too.",
  },
  {
    value: "realtime",
    question: "Is availability updated in real time for everyone?",
    answer:
      "Yes. SpacetimeDB pushes every change to all connected clients the moment it's committed. If your DM is watching the scheduler while players fill in their slots, they'll see the heatmap shift live — no need to reload the page or wait for an email summary.",
  },
];

export default function App() {
  const [eventName, setEventName] = useState("");
  const [sliderIndex, setSliderIndex] = useState(DEFAULT_SLIDER_INDEX);
  const [selectedDays, setSelectedDays] = useState<number[]>(() => [0, 1, 2, 3, 4, 5, 6]);
  const [inkEnabled, setInkEnabled] = useState(true);
  const [creating, setCreating] = useState(false);
  const [creationError, setCreationError] = useState<string | null>(null);
  const [membership, setMembership] = useState<MembershipStatus | null>(null);
  const [memberVoice, setMemberVoice] = useState(false);
  const [reportsEnabled, setReportsEnabled] = useState(false);
  const [reportEmail, setReportEmail] = useState('');
  const navigate = useNavigate();
  const { isActive, getConnection } = useSpacetimeDB();
  const connection = isActive ? getConnection() as DbConnection | null : null;

  useEffect(() => {
    setMembership(null);
    setMemberVoice(false);
    setReportsEnabled(false);
    if (!connection) return;
    let stale = false;
    void connection.procedures.getMembership({}).then(status => { if (!stale) setMembership(status); }).catch(() => {});
    void connection.procedures.getReportConfiguration({}).then(enabled => { if (!stale) setReportsEnabled(enabled); }).catch(() => {});
    return () => { stale = true; };
  }, [connection]);

  const selectedMinutes = DURATION_STEPS[sliderIndex];

  function handleEventNameChange(e: React.ChangeEvent<HTMLInputElement>) {
    setEventName(e.target.value);
  }

  function handleSliderChange(value: number[]) {
    setSliderIndex(value[0]);
  }

  function handleCreateEvent() {
    const connection = getConnection() as DbConnection | null;
    if (!connection || creating) return;

    const id = newEventId();
    const name = eventName.trim() || "Untitled event";
    setCreating(true);
    setCreationError(null);

    // The navigation waits for the round trip now, so a refusal is reported
    // here where the user can retry instead of on a page for an event that was
    // never created. A normal creation is one fast call, so this is not felt.
    const args = { id, name, durationMinutes: selectedMinutes, days: new Uint8Array(selectedDays) };
    const useCredit = Boolean(import.meta.env.VITE_VOICE_WORKER_URL && memberVoice && membership?.active);
    const email = reportsEnabled ? reportEmail.trim() : '';
    const create = async () => {
      if (useCredit || email) {
        const refusal = await connection.procedures.createEventWithOptions({
          ...args, inkEnabled, memberVoice: useCredit, reportEmail: email, reportOffsetMinutes: currentOffsetMinutes(),
        });
        if (refusal) {
          window.dispatchEvent(new CustomEvent("bug:activity", { detail: "creation refused" }));
          setCreationError(refusal);
          setCreating(false);
          if (useCredit) void connection.procedures.getMembership({}).then(setMembership).catch(() => {});
          return;
        }
      } else if (inkEnabled) {
        await connection.reducers.createEvent(args);
      } else {
        await connection.reducers.createEventWithoutInk(args);
      }
      window.dispatchEvent(new CustomEvent("bug:activity", { detail: "created event" }));
      navigate(`/event/${id}`);
    };
    void create().catch((error: unknown) => {
      setCreating(false);
      window.dispatchEvent(new CustomEvent("bug:activity", { detail: "creation failed" }));
      setCreationError(isServiceUnavailable(error)
        ? SERVICE_UNAVAILABLE_MESSAGE
        : "Couldn’t create the event. Please try again.");
    });
  }

  return (
    <div className="landing">
      <ScrollBackground />
      <SiteHeader />
      <main>
        <Hero />
        <section id="scheduler" tabIndex={-1} className="workspace-section" aria-labelledby="scheduler-title">
          <div className="section-intro">
            <h2 id="scheduler-title">Create an event</h2>
            <p>Choose a duration and the days that suit your group. You’ll get a link to share.</p>
            <CorrectedHeading />
          </div>
          {SHOW_MEMBER_SIGN_IN && (
            <MembershipPanel key={connection?.identity?.toHexString() ?? 'disconnected'} connection={connection} membership={membership} onChange={status => {
              setMembership(status);
              if (!status.active || status.remainingVoiceCredits === 0) setMemberVoice(false);
            }} />
          )}
          <form className="setup-card" onSubmit={event => {
            event.preventDefault();
            if (isActive && !creating) handleCreateEvent();
          }}>
            <div className="field">
              <label htmlFor="event-name">Event name</label>
              <Input id="event-name" placeholder="e.g. Weekly game night" value={eventName}
                onChange={handleEventNameChange} className="h-11 px-3.5 text-base" />
            </div>
            <div className="field">
              <div className="field-heading"><span>Duration</span><output>{formatDuration(selectedMinutes)}</output></div>
              <Slider min={0} max={MAX_SLIDER_INDEX} step={1} value={[sliderIndex]}
                thumbLabel="Duration" thumbValueText={formatDuration(selectedMinutes)}
                onValueChange={handleSliderChange} className="h-6" />
              <div className="range-labels"><span>15 minutes</span><span>4 days</span></div>
            </div>
            <DayPicker selected={selectedDays} onChange={setSelectedDays} />
            <div className="ink-setting">
              <div>
                <label htmlFor="event-ink">Ink minigame</label>
                <p id="event-ink-help">Let participants paint the meeting background.</p>
              </div>
              <Switch id="event-ink" checked={inkEnabled} onCheckedChange={setInkEnabled}
                aria-describedby="event-ink-help" />
            </div>
            {import.meta.env.VITE_VOICE_WORKER_URL && membership?.active && (
              <div className="ink-setting">
                <div>
                  <label htmlFor="member-voice">15-minute voice call</label>
                  <p id="member-voice-help">
                    {membership.remainingVoiceCredits > 0
                      ? `Uses one of your ${membership.remainingVoiceCredits} remaining credits at creation. Up to six people in voice.`
                      : 'No voice credits left this UTC month. The free five-minute call is still available.'}
                  </p>
                </div>
                <Switch id="member-voice" checked={memberVoice && membership.remainingVoiceCredits > 0}
                  disabled={!membership.remainingVoiceCredits || creating} onCheckedChange={setMemberVoice}
                  aria-describedby="member-voice-help" />
              </div>
            )}
            {reportsEnabled && (
              <div className="field">
                <label htmlFor="event-report-email">Email summary (optional)</label>
                <Input id="event-report-email" type="email" autoComplete="email" value={reportEmail}
                  maxLength={254} placeholder="you@example.com" aria-describedby="event-report-help"
                  onChange={event => setReportEmail(event.target.value)} />
                <p id="event-report-help" className="text-sm text-muted-foreground">
                  Confirm the address from your inbox. When the meeting closes, we’ll email its best times and weekly availability.
                </p>
              </div>
            )}
            <Button size="lg" type="submit" disabled={!isActive || creating} className="create-button">
              {creating ? "Creating…" : "Create event"}
            </Button>
            {!isActive && <p className="connection-note" role="status">Connecting to the scheduler…</p>}
            {creationError && <p className="connection-note" role="alert">{creationError}</p>}
          </form>
        </section>

        <section id="faq" className="workspace-section faq-section" aria-labelledby="faq-title">
          <div className="section-intro"><h2 id="faq-title">Frequently asked questions</h2></div>
          <Accordion type="single" collapsible>
            {FAQ_ITEMS.map(item => (
              <AccordionItem key={item.value} value={item.value}>
                <AccordionTrigger className="py-5 text-base hover:no-underline">{item.question}</AccordionTrigger>
                <AccordionContent className="pb-5 text-base leading-relaxed text-muted-foreground">{item.answer}</AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        </section>
      </main>
      <footer className="site-footer">
        <span>Some Time Next Week? by Naif</span>
        <a href="https://www.pexels.com/photo/trains-passing-through-a-subway-station-platform-4503023/">
          Background photo by Szabó Viktor on Pexels
        </a>
        <a href="https://spacetimedb.com/">Built with SpacetimeDB</a>
      </footer>
    </div>
  );
}
