import { useEffect, useState, type Ref } from 'react';

import type { VoiceSummary } from '@/components/MeetingVoiceChat';

/**
 * The narrow-screen controls of a meeting: a chat bubble that opens the chat
 * pop-up, and a tab pinned to the bottom edge that reports the voice call and
 * scrolls down to it. Both are hidden by CSS once the side column fits.
 */

interface ChatBubbleProps {
  open: boolean;
  unread: number;
  controls: string;
  onToggle: () => void;
  buttonRef?: Ref<HTMLButtonElement>;
}

export function ChatBubble({ open, unread, controls, onToggle, buttonRef }: ChatBubbleProps) {
  const label = open ? 'Close chat' : unread > 0 ? `Open chat, ${unread} unread` : 'Open chat';
  return (
    <button ref={buttonRef} type="button" className="chat-bubble" aria-expanded={open} aria-controls={controls}
      aria-label={label} onClick={onToggle}>
      {open ? (
        <span aria-hidden="true" className="text-2xl leading-none">×</span>
      ) : (
        <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor"
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z" />
        </svg>
      )}
      {!open && unread > 0 && <span className="chat-bubble-badge" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}
    </button>
  );
}

const TAB_TEXT: Record<VoiceSummary['kind'], { title: string; detail?: string; tone: string }> = {
  off: { title: 'Voice unavailable', tone: 'idle' },
  'no-seat': { title: 'Voice', detail: 'Take a seat to join', tone: 'idle' },
  'no-call': { title: 'No call', detail: 'Tap to start one', tone: 'idle' },
  waiting: { title: 'Someone’s waiting', detail: 'Tap to join voice', tone: 'live' },
  live: { title: 'Call in progress', detail: 'You’re not in it', tone: 'live' },
  joining: { title: 'Joining voice…', tone: 'pending' },
  lobby: { title: 'You’re in voice', detail: 'Waiting for others', tone: 'pending' },
  connecting: { title: 'Connecting…', tone: 'pending' },
  'in-call': { title: 'In call', tone: 'on' },
  ended: { title: 'Voice time used', tone: 'idle' },
};

const clock = (ms: number) => {
  const seconds = Math.max(0, Math.ceil(ms / 1_000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

export function VoiceTab({ summary, targetId }: { summary: VoiceSummary; targetId: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (summary.endsAt === null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [summary.endsAt]);

  const text = TAB_TEXT[summary.kind];
  const detail = summary.kind === 'in-call'
    ? [summary.endsAt !== null ? clock(summary.endsAt - now) : null, summary.micOn ? 'Mic on' : 'Muted'].filter(Boolean).join(' · ')
    : text.detail;

  return (
    <a className="voice-tab" href={`#${targetId}`} data-tone={text.tone}
      onClick={event => {
        const target = document.getElementById(targetId);
        if (!target) return;
        event.preventDefault();
        // Lands the panel just above the fixed controls (see .board-voice scroll-margin).
        target.scrollIntoView({ block: 'end' });
        target.focus({ preventScroll: true });
      }}>
      <span className="voice-tab-dot" aria-hidden="true" />
      <span className="voice-tab-title">{text.title}</span>
      {detail && <span className="voice-tab-detail">{detail}</span>}
      <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
        strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>
    </a>
  );
}
