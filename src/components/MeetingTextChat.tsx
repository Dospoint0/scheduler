import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useTable } from 'spacetimedb/react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { displayName } from '@/lib/session';
import { tables, type DbConnection } from '@/module_bindings';

interface MeetingTextChatProps {
  eventId: string;
  identity: string | null;
  connection: DbConnection | null;
  seated: boolean;
  names: ReadonlyMap<string, string>;
  /** Shows a close button; used when the chat is a pop-up. */
  onClose?: () => void;
  /** Reports how many loaded messages came from other people, for an unread badge. */
  onOthersMessageCount?: (count: number) => void;
}

const MESSAGE_MAX_LENGTH = 500;
const messageTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

export function MeetingTextChat(props: MeetingTextChatProps) {
  const heading = useId();
  const { seated, connection, eventId, onClose } = props;
  return (
    <section aria-labelledby={heading} className="flex min-h-0 min-w-0 flex-auto flex-col rounded-xl border border-border bg-card p-3 text-card-foreground">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 id={heading} className="text-sm font-semibold">Meeting chat</h2>
        {onClose && (
          <Button type="button" variant="ghost" size="sm" className="chat-close -my-1" aria-label="Close chat" onClick={onClose}>
            <span aria-hidden="true" className="text-lg leading-none">×</span>
          </Button>
        )}
      </div>
      {seated && connection ? (
        <ChatStream key={eventId} {...props} connection={connection} />
      ) : (
        <p className="text-sm text-muted-foreground">Take a seat to read and send messages.</p>
      )}
    </section>
  );
}

function ChatStream({ eventId, identity, connection, names, onOthersMessageCount }: MeetingTextChatProps & { connection: DbConnection }) {
  const query = useMemo(() => tables.meetingChat.where(row => row.eventId.eq(eventId)), [eventId]);
  const [rows, ready] = useTable(query);
  const messages = useMemo(() => [...rows].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0), [rows]);
  const othersCount = useMemo(
    () => messages.filter(message => message.identity.toHexString() !== identity).length,
    [messages, identity]
  );
  const countListener = useRef(onOthersMessageCount);
  countListener.current = onOthersMessageCount;
  useEffect(() => {
    if (ready) countListener.current?.(othersCount);
  }, [ready, othersCount]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const log = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  useLayoutEffect(() => {
    if (log.current && stickToBottom.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages, ready]);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = draft.trim();
    if (!ready || !body || sending) return;
    setSending(true);
    setError('');
    try {
      await connection.reducers.sendMeetingChat({ eventId, body });
      setDraft(current => current === draft ? '' : current);
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      setError(detail.includes('wait a second')
        ? 'Please wait a second before sending another message.'
        : 'Message not sent. Please try again.');
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      <div
        ref={log}
        role="log"
        aria-label="Meeting messages"
        aria-busy={!ready}
        tabIndex={0}
        className="mb-2 min-h-24 flex-auto overflow-y-auto rounded-md bg-muted/40 p-2 text-sm"
        onScroll={({ currentTarget: box }) => {
          stickToBottom.current = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
        }}
      >
        {!ready || messages.length === 0 ? (
          <p className="text-muted-foreground">{ready ? 'No messages yet.' : 'Connecting to chat…'}</p>
        ) : (
          <ol className="space-y-2">
            {messages.map(message => {
              const sender = message.identity.toHexString();
              const sentAt = message.sentAt.toDate();
              return (
                <li key={message.id.toString()}>
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="break-all font-medium">{sender === identity ? 'You' : displayName(sender, names.get(sender))}</span>
                    <time className="text-xs text-muted-foreground" dateTime={sentAt.toISOString()}>{messageTime.format(sentAt)}</time>
                  </div>
                  <p className="wrap-anywhere whitespace-pre-wrap">{message.body}</p>
                </li>
              );
            })}
          </ol>
        )}
      </div>
      <form className="flex items-center gap-2" onSubmit={send}>
        <Input
          aria-label="Message"
          autoComplete="off"
          disabled={!ready}
          maxLength={MESSAGE_MAX_LENGTH}
          placeholder="Write a message…"
          value={draft}
          onChange={event => setDraft(event.currentTarget.value)}
        />
        <Button type="submit" disabled={!ready || !draft.trim() || sending}>{sending ? 'Sending…' : 'Send'}</Button>
      </form>
      {error && <p role="alert" className="mt-2 text-xs text-destructive">{error}</p>}
    </>
  );
}
