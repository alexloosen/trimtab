import type { Message } from '@trimtab/core';
import { Time } from './values.tsx';

/** A case's emails, oldest first, as a reader would follow them. */
export function Conversation({ messages }: { messages: Message[] }) {
  return (
    <div className="stack">
      {messages.map((message) => (
        <article key={message.id} className={`card message message-${message.direction}`}>
          <header className="message-head">
            <span className="badge">{message.direction === 'in' ? 'Received' : 'Sent'}</span>
            <span>
              {message.direction === 'in' ? (
                <>
                  from <strong>{message.from.name ?? message.from.address}</strong>
                  {message.from.name && <span className="muted"> &lt;{message.from.address}&gt;</span>}
                </>
              ) : (
                <>
                  to <strong>{message.to.join(', ')}</strong>
                </>
              )}
            </span>
            <span className="spacer" />
            <span className="muted small">
              <Time iso={message.sentAt} />
            </span>
          </header>
          <p className="message-subject">{message.subject || <span className="muted">(no subject)</span>}</p>
          <p className="mail-body">{message.text || <span className="muted">(no text)</span>}</p>
        </article>
      ))}
    </div>
  );
}
