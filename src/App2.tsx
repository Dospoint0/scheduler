import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useSpacetimeDB } from "spacetimedb/react";
import { ThemeToggle } from "@/components/switchTheme";
import { CorrectedHeading } from "@/components/hero"
import { DayPicker } from "@/components/DayPicker";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { newEventId } from "@/lib/eventId";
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
      "Some Time Next Week is a live scheduling tool built for small groups who need to coordinate recurring events — like weekly D&D sessions — without the usual back-and-forth. Create an event, share a link, and everyone marks when they're free. The best time surfaces automatically.",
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
      "Once an event is created, participants open their unique link and drag across the times they're available. SpacetimeDB reducers merge everyone's selections server-side and broadcast the updated heatmap to all open sessions simultaneously. The 'best slot' is always up to date.",
  },
  {
    value: "accounts",
    question: "Do participants need accounts to respond?",
    answer:
      "No. Participants receive a direct link to the event and can mark their availability immediately. The organiser is the only person who needs an account, and even that is optional for small one-off events.",
  },
  {
    value: "realtime",
    question: "Is availability updated in real time for everyone?",
    answer:
      "Yes. SpacetimeDB pushes every change to all connected clients the moment it's committed. If your DM is watching the scheduler while players fill in their slots, they'll see the heatmap shift live — no need to reload the page or wait for an email summary.",
  },
];

// ---------------------------------------------------------------------------
// Subcomponents
// ---------------------------------------------------------------------------

function Navbar() {
  return (
    <header className="sticky top-0 z-50 w-full border-b border-border/40 bg-background/80 backdrop-blur-sm">
      <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-6">
        <span className="text-sm font-semibold tracking-tight text-foreground">
          Naif
        </span>

        <span className="absolute left-1/2 -translate-x-1/2 text-sm font-medium text-muted-foreground hidden sm:block">
          Some Time Next Week?
        </span>

        <ThemeToggle />
      </div>
    </header>
  );
}

/**
 * Renders the hero heading with the intentional strikethrough correction:
 *   "S[a̶→o]me time next week?"
 */
// function CorrectedHeading() {
//   return (
//     <h1 className="text-5xl sm:text-6xl md:text-7xl font-bold tracking-tight text-foreground leading-none select-none">
//       S
//       {/* "a" struck through — the "mistake" */}
//       <span className="relative inline-block">
//         <span
//           aria-hidden="true"
//           className="line-through decoration-2 text-muted-foreground/60"
//         >
//           a
//         </span>
//         {/* "o" superimposed above — the correction, in the accent colour */}
//         <span
//           aria-hidden="true"
//           className="absolute -top-4 left-1/2 -translate-x-1/2 text-3xl sm:text-4xl font-bold text-primary pointer-events-none"
//           style={{ lineHeight: 1 }}
//         >
//           o
//         </span>
//       </span>
//       me time next week?
//     </h1>
//   );
// }

// ---------------------------------------------------------------------------
// Main page
// ---------------------------------------------------------------------------

export default function App() {
  const [eventName, setEventName] = useState("");
  const [sliderIndex, setSliderIndex] = useState(DEFAULT_SLIDER_INDEX);
  const [selectedDays, setSelectedDays] = useState<number[]>(() => [0, 1, 2, 3, 4, 5, 6]);
  const [creating, setCreating] = useState(false);
  /** Set only when the server refused for a capacity reason; see `lib/errors`. */
  const [unavailable, setUnavailable] = useState(false);
  const navigate = useNavigate();
  const { isActive, getConnection } = useSpacetimeDB();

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
    setUnavailable(false);

    // The navigation waits for the round trip now, so a refusal is reported
    // here where the user can retry instead of on a page for an event that was
    // never created. A normal creation is one fast call, so this is not felt.
    connection.reducers
      .createEvent({
        id,
        name,
        durationMinutes: selectedMinutes,
        days: new Uint8Array(selectedDays),
      })
      .then(() => {
        navigate(`/event/${id}`);
      })
      .catch((error: unknown) => {
        console.error("Could not create the event", error);
        setCreating(false);
        if (isServiceUnavailable(error)) {
          // Which limit was hit, if any, stays in the console: the page says
          // the same thing whether the server is rate-limiting or otherwise
          // out of room.
          setUnavailable(true);
          return;
        }
        // Anything else is the missing-event screen's to explain.
        navigate(`/event/${id}`);
      });
  }

  return (
    <div className="min-h-screen bg-background text-foreground antialiased">
      <Navbar />

      {/* ── Hero + form ─────────────────────────────────────────────────── */}
      <main className="mx-auto max-w-2xl px-6 py-24 sm:py-32 flex flex-col items-center gap-10">

        {/* Heading */}
        <div className="text-center flex flex-col items-center gap-5">
          <CorrectedHeading />
          <p className="text-base sm:text-lg text-muted-foreground max-w-md leading-relaxed">
            Enter your event name and desired duration. We'll help everyone find
            the best time.
          </p>
        </div>

        {/* Card */}
        <div className="w-full rounded-2xl border border-border/60 bg-card shadow-sm p-6 sm:p-8 flex flex-col gap-7 transition-shadow duration-300 hover:shadow-md">

          {/* Event name */}
          <div className="flex flex-col gap-2">
            <label
              htmlFor="event-name"
              className="text-sm font-medium text-foreground"
            >
              Event name
            </label>
            <Input
              id="event-name"
              placeholder="Enter the event name"
              value={eventName}
              onChange={handleEventNameChange}
              className="h-10 text-sm"
            />
          </div>

          {/* Duration */}
          <div className="flex flex-col gap-4">
            <label className="text-sm font-medium text-foreground">
              Duration
            </label>
            <Slider
              min={0}
              max={MAX_SLIDER_INDEX}
              step={1}
              value={[sliderIndex]}
              onValueChange={handleSliderChange}
              className="w-full"
            />
            <div className="flex justify-between items-center">
              <span className="text-xs text-muted-foreground">15 minutes</span>
              <span className="text-sm font-semibold text-primary tabular-nums">
                {formatDuration(selectedMinutes)}
              </span>
              <span className="text-xs text-muted-foreground">4 days</span>
            </div>
          </div>

          {/* Days */}
          <DayPicker selected={selectedDays} onChange={setSelectedDays} />

          {/* CTA */}
          <Button
            size="lg"
            disabled={!isActive || creating}
            className="w-full mt-1 text-sm font-semibold tracking-wide transition-all duration-200 hover:scale-[1.015] active:scale-100"
            onClick={handleCreateEvent}
          >
            {creating ? "Creating…" : "Create Event"}
          </Button>

          {unavailable ? (
            <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-700 dark:text-amber-300">
              {SERVICE_UNAVAILABLE_MESSAGE}
            </p>
          ) : null}
        </div>
      </main>

      {/* ── FAQ ─────────────────────────────────────────────────────────── */}
      <section className="mx-auto max-w-2xl px-6 pb-24">
        <h2 className="text-xl font-semibold text-foreground mb-6 text-center tracking-tight">
          Frequently asked questions
        </h2>

        <Accordion type="single" collapsible className="w-full space-y-1">
          {FAQ_ITEMS.map((item) => (
            <AccordionItem
              key={item.value}
              value={item.value}
              className="rounded-lg border border-border/50 px-4 transition-colors duration-150 hover:border-border"
            >
              <AccordionTrigger className="text-sm font-medium text-left py-4 hover:no-underline">
                {item.question}
              </AccordionTrigger>
              <AccordionContent className="text-sm text-muted-foreground pb-4 leading-relaxed">
                {item.answer}
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      </section>

      {/* ── Footer ──────────────────────────────────────────────────────── */}
      <footer className="border-t border-border/40 py-6 text-center text-xs text-muted-foreground/60">
        Some Time Next Week? — built with SpacetimeDB
      </footer>
    </div>
  );
}
