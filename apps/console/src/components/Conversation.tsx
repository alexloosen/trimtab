import type { Message } from '@trimtab/core';
import { Time } from './values.tsx';

function messageLabel(message: Message): { badge: string; showAuthorPrefix: 'by' | 'from' | 'to' } {
  if (message.messageId.startsWith('case:') && message.messageId.endsWith(':brief')) {
    return { badge: 'Brief', showAuthorPrefix: 'by' };
  }
  if (message.messageId.startsWith('steering:')) {
    return { badge: 'Steering note', showAuthorPrefix: 'by' };
  }
  if (message.messageId.startsWith('github:') && message.messageId.endsWith(':issue')) {
    return { badge: 'GitHub issue', showAuthorPrefix: 'by' };
  }
  if (message.messageId.startsWith('github:') && message.messageId.includes(':comment:')) {
    return { badge: message.direction === 'out' ? 'Agent comment' : 'Issue comment', showAuthorPrefix: 'by' };
  }
  return message.direction === 'in'
    ? { badge: 'Received', showAuthorPrefix: 'from' }
    : { badge: 'Sent', showAuthorPrefix: 'to' };
}

/** A case's conversation (briefs, synced GitHub issue threads, and emails), oldest first. */
export function Conversation({ messages }: { messages: Message[] }) {
  return (
    <div className="stack">
      {messages.map((message) => {
        const { badge, showAuthorPrefix } = messageLabel(message);
        return (
          <article key={message.id} className={`card message message-${message.direction}`}>
            <header className="message-head">
              <span className="badge">{badge}</span>
              <span>
                {showAuthorPrefix === 'to' ? (
                  <>
                    to <strong>{message.to.join(', ')}</strong>
                  </>
                ) : (
                  <>
                    {showAuthorPrefix} <strong>{message.from.name ?? message.from.address}</strong>
                    {message.from.name && message.from.name !== message.from.address && (
                      <span className="muted"> &lt;{message.from.address}&gt;</span>
                    )}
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
        );
      })}
    </div>
  );
}
