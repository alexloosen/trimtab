import type { Action, Case } from '@trimtab/core';
import { TRIAGE_CLOSE, TRIAGE_REPLY } from '@trimtab/core/domain';
import { useState } from 'react';
import { api } from '../api.ts';
import { Time } from './values.tsx';

/** Older replies require an explicit review. Never infer intent from the text displayed here. */
export function TicketResolution({ item, actions, mayDecide, refresh }: {
  item: Case; actions: Action[]; mayDecide: boolean; refresh: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [review, setReview] = useState<{ replyId: string; version: string }>();
  if (!item.externalRef?.startsWith('clickup:')) return null;
  const { ticket, resolution } = item;
  const reply = actions.findLast(action => action.type === TRIAGE_REPLY && action.status === 'executed' &&
    action.payload.kind === 'feature' && item.externalRef === 'clickup:' + String(action.target.taskId) &&
    (item.requestRevision ?? 1) === (action.payload.requestRevision ?? 1) &&
    action.execution?.connectorId === 'n8n' && action.execution.result?.commentId && !action.execution.result.simulated);
  const close = actions.findLast(action => action.type === TRIAGE_CLOSE && action.target.replyId === reply?.id &&
    action.target.requestRevision === (item.requestRevision ?? 1));
  const pending = close && ['queued', 'approved', 'executing'].includes(close.status);
  const uncertain = close?.execution?.reconciliation === 'required';
  const canReview = mayDecide && reply && !pending && !uncertain && item.status === 'open';
  async function submit(operation: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await operation();
      refresh();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setBusy(false);
    }
  }
  return <div className="stack-sm small">
    {item.status === 'open' && !close && reply?.payload.outcome === 'already_implemented' && !item.ticketIssue &&
      <strong>Instructions posted · Closure pending. Check ClickUp if this persists.</strong>}
    {mayDecide && <div className="row">
      <button className="button small" type="button" disabled={busy} onClick={() => submit(async () => {
        await api.checkTicket(item.id);
        setReview(undefined);
      })}>Check ClickUp status</button>
      {canReview && <button className="button small" type="button" disabled={busy}
        onClick={() => submit(async () => {
          const checked = await api.checkTicket(item.id);
          if (checked.ticket) setReview({ replyId: reply.id, version: checked.ticket.version });
        })}>Review earlier reply</button>}
    </div>}
    {canReview && review?.replyId === reply.id && ticket?.version === review.version &&
      <div className="callout stack-sm">
        <strong>Already implemented?</strong>
        <p>{String(reply.payload.comment)}</p>
        <p>Sent <Time iso={reply.updatedAt} />. No second comment or assignment will be sent.</p>
        {ticket.closeStatus && !item.ticketIssue && ticket.requestRevision === (item.requestRevision ?? 1) ? <>
          <p>Request closure of {item.externalRef} as <strong>{ticket.closeStatus}</strong> under policy.
            This can run immediately. Trimtab closes the case after verification.</p>
          <div className="row">
            <button type="button" className="button primary small" disabled={busy} onClick={() => submit(async () => {
              await api.closeTicket(item.id, reply.id, review.version);
              setReview(undefined);
            })}>Propose closure</button>
            <button type="button" className="button small" onClick={() => setReview(undefined)}>Cancel</button>
          </div>
        </> : <button type="button" className="button small" onClick={() => setReview(undefined)}>Cancel</button>}
      </div>}
    {mayDecide && resolution && item.status === 'closed' && <details>
      <summary>Reopen case</summary>
      <p>Keep this history and permit new work. This leaves ClickUp unchanged. Set Implementation revision to
        {' '}{(item.requestRevision ?? 1) + 1} there before requesting another implementation.</p>
      <button type="button" className="button small" disabled={busy}
        onClick={() => submit(() => api.reopenCase(item.id, resolution.actionId))}>Reopen for new work</button>
    </details>}
    {error && <p role="alert" className="error-note">{error}</p>}
  </div>;
}
