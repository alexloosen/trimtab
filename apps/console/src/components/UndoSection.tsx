import { commitsIn } from '@trimtab/core/domain';
import { useState } from 'react';
import { api, type RollbackItem } from '../api.ts';
import { useRefresh } from '../lib/refresh.ts';
import { Commits } from './Commits.tsx';
import { StatusBadge } from './badges.tsx';

const STATE_CLASSES: Record<RollbackItem['undo']['state'], string> = {
  possible: '',
  'in progress': 'status-queued',
  undone: 'status-executed',
  'not possible': 'status-rejected',
  'nothing to undo': '',
};

function recoveryOutcome({ state, restores }: RollbackItem['undo']): string {
  if (state === 'not possible') return 'Manual follow-up';
  if (state === 'undone') return restores ? 'Restored' : 'Compensated';
  if (state === 'possible') return restores ? 'Restore' : 'Compensate';
  return state;
}

/** How undoing goes, in the person's terms: back as it was, or answered with a counter-action (ADR 0027). */
function HowUndone({ undo }: { undo: RollbackItem['undo'] }) {
  if (!undo.how) return null;
  return (
    <p className="muted small">
      {undo.how}
      {undo.restores === false && ' — a counter-action: what happened stays visible'}
    </p>
  );
}

/**
 * Undoing what a case did (ADRs 0017, 0027): every executed action, newest first, with whether and
 * how Trimtab can undo it. Approvers undo one action, roll the case back to before one, or roll
 * back the whole case; undoing is an action of its own, rated by the policy, and rolling back
 * pauses the case's pipeline first. Sent mail is answered with a retraction, whose text they write.
 */
export function UndoSection({ caseId, items, mayDecide }: { caseId: string; items: RollbackItem[]; mayDecide: boolean }) {
  const { bump } = useRefresh();
  const [reason, setReason] = useState('');
  const [retraction, setRetraction] = useState('');
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const possible = items.filter((item) => item.undo.state === 'possible');
  const asksForRetraction = possible.some((item) => item.undo.accepts.includes('body'));

  async function run(task: () => Promise<unknown>) {
    if (reason.trim() === '') {
      setState({ busy: false, error: 'Say why first: the reason goes with every undo action.' });
      return;
    }
    setState({ busy: true, error: null });
    try {
      await task();
      setReason('');
      setRetraction('');
      setState({ busy: false, error: null });
      bump();
    } catch (e) {
      setState({ busy: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  const payload = retraction.trim() ? { body: retraction.trim() } : undefined;
  const payloadFor = (item: RollbackItem) => (payload && item.undo.accepts.includes('body') ? payload : undefined);

  return (
    <div className="stack">
      <div>
        <h3>Rollback preview</h3>
        <p>Rollback pauses the pipeline and proposes each available step, newest first. Policy applies to each proposal.</p>
        <ol>
          {items.map(({ action, undo }) => (
            <li key={action.id}>
              <strong>{recoveryOutcome(undo)}</strong> · <code>{action.type}</code>
              {action.type === 'mail.send' && undo.restores === false && ' · A retraction sends another message. The original mail stays delivered.'}
            </li>
          ))}
        </ol>
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Executed action</th>
              <th>Undo</th>
              {mayDecide && <th />}
            </tr>
          </thead>
          <tbody>
            {items.map((item, index) => {
              // This one and everything executed after it (the rows above) that can still be undone.
              const reach = items.slice(0, index + 1).filter((candidate) => candidate.undo.state === 'possible').length;
              return (
                <tr key={item.action.id}>
                  <td className="wide">
                    <code>{item.action.type}</code> <span className="muted">by {item.action.agentId}</span> <StatusBadge status={item.action.status} />
                    {item.action.execution?.result?.summary !== undefined && (
                      <p className="muted small">{String(item.action.execution.result.summary)}</p>
                    )}
                    <Commits commits={commitsIn(item.action.execution?.result)} />
                  </td>
                  <td>
                    <span className={`badge status ${STATE_CLASSES[item.undo.state]}`}>{item.undo.state}</span>
                    {item.undo.reason && <p className="muted small">{item.undo.reason}</p>}
                    {item.undo.state === 'possible' && <HowUndone undo={item.undo} />}
                  </td>
                  {mayDecide && (
                    <td className="nowrap">
                      <div className="row">
                        {item.undo.state === 'possible' && (
                          <button
                            type="button"
                            className="button small"
                            disabled={state.busy}
                            onClick={() => void run(() => api.undo(item.action.id, reason, payloadFor(item)))}
                          >
                            Undo
                          </button>
                        )}
                        {index > 0 && reach > 1 && (
                          <button
                            type="button"
                            className="button small"
                            disabled={state.busy}
                            title={`Undoes this and the ${reach - 1 === 1 ? 'action' : `${reach - 1} actions`} after it, newest first`}
                            onClick={() => void run(() => api.rollback(caseId, reason, { from: item.action.id, ...(payload ? { payload } : {}) }))}
                          >
                            Roll back to here
                          </button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {mayDecide && possible.length > 0 && (
        <div className="card form-card">
          <label className="field">
            <span>Why undo (goes with every undo action)</span>
            <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="The customer withdrew the request" disabled={state.busy} />
          </label>
          {asksForRetraction && (
            <label className="field">
              <span>Retraction for sent mail (optional; sent to the recipient in the same thread)</span>
              <textarea
                rows={3}
                value={retraction}
                onChange={(e) => setRetraction(e.target.value)}
                placeholder="Please disregard our previous message. It was sent in error."
                disabled={state.busy}
              />
            </label>
          )}
          {state.error && (
            <p className="error-note" role="alert">
              {state.error}
            </p>
          )}
          <div className="row">
            <button
              type="button"
              className="button danger"
              disabled={state.busy}
              onClick={() => void run(() => api.rollback(caseId, reason, payload ? { payload } : {}))}
            >
              Roll back the case
            </button>
            <span className="muted small">
              Pauses the case's pipeline and proposes undoing {possible.length === 1 ? 'the one action' : `all ${possible.length} actions`} that can be undone,
              newest first. “Roll back to here” stops at one step.
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
