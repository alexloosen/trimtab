import type { Action, Message } from '@trimtab/core';
import { ActorName, Time } from './values.tsx';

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

type ConversationItem =
  | { kind: 'message'; at: number; message: Message }
  | { kind: 'decision'; at: number; action: Action };

/**
 * A case's conversation (briefs, synced GitHub issue threads, emails, steering notes, and human
 * approval/rejection comments on decided actions), oldest first.
 */
export function Conversation({ messages, actions = [] }: { messages: Message[]; actions?: Action[] }) {
  const decisionItems: ConversationItem[] = actions
    .filter((action) => action.decision?.by.type === 'human' && Boolean(action.decision.comment?.trim()))
    .map((action) => ({
      kind: 'decision' as const,
      at: Date.parse(action.decision!.at),
      action,
    }));
  const items: ConversationItem[] = [
    ...messages.map((message) => ({ kind: 'message' as const, at: Date.parse(message.sentAt), message })),
    ...decisionItems,
  ].sort((a, b) => a.at - b.at);

  return (
    <div className="stack">
      {items.map((item) => {
        if (item.kind === 'decision') {
          const { action } = item;
          const decision = action.decision!;
          const rejected = action.status === 'rejected';
          return (
            <article key={`decision:${action.id}`} className="card message message-out">
              <header className="message-head">
                <span className={`badge status ${rejected ? 'status-rejected' : 'status-executed'}`}>
                  {rejected ? 'Rejected' : 'Approved'}
                </span>
                <span>
                  by <strong><ActorName actor={decision.by} /></strong> on <code>{action.type}</code>
                </span>
                <span className="spacer" />
                <span className="muted small">
                  <Time iso={decision.at} />
                </span>
              </header>
              <p className="mail-body">{decision.comment}</p>
            </article>
          );
        }
        const { message } = item;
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
