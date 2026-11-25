import type { Services } from '../services/index.ts';
import type { DeliverMail } from './imap-watcher.ts';

/**
 * Where an incoming mail goes: a reply to an approval notification decides its action; anything
 * else is customer mail for a case, unless the mailbox is for approvals only. Then it is left
 * unread for the people who share the mailbox.
 */
export function deliverMail(services: Pick<Services, 'approvals' | 'messages'>, opensCases: boolean): DeliverMail {
  return async (message) => {
    if (await services.approvals.handleReply(message)) return 'new';
    if (!opensCases) return 'left';
    return (await services.messages.receive(message)) === null ? 'known' : 'new';
  };
}
