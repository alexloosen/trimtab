import { useState } from 'react';
import { api, type RollbackItem } from '../api.ts';
import { useRefresh } from '../lib/refresh.ts';
import { StatusBadge } from './badges.tsx';

const STATE_CLASSES: Record<RollbackItem['undo']['state'], string> = {
  possible: '',
  'in progress': 'status-queued',
  undone: 'status-executed',
  'not possible': 'status-rejected',
};

/**
 * Undoing what a case did (ADR 0017): every executed action, newest first, with whether Trimtab can
 * undo it. Approvers undo one action or roll back the whole case; undoing is an action of its own,
 * rated by the policy, and rolling back pauses the case's pipeline first.
 */
export function UndoSection({ caseId, items, mayDecide }: { caseId: string; items: RollbackItem[]; mayDecide: boolean }) {
  const { bump } = useRefresh();
  const [reason, setReason] = useState('');
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const undoable = items.filter((item) => item.undo.state === 'possible').length;

  async function run(task: () => Promise<unknown>) {
    if (reason.trim() === '') {
      setState({ busy: false, error: 'Say why first: the reason goes with every undo action.' });
      return;
    }
    setState({ busy: true, error: null });
    try {
      await task();
      setReason('');
      setState({ busy: false, error: null });
      bump();
    } catch (e) {
      setState({ busy: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  return (
    <div className="stack">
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
            {items.map((item) => (
              <tr key={item.action.id}>
                <td className="wide">
                  <code>{item.action.type}</code> <span className="muted">by {item.action.agentId}</span> <StatusBadge status={item.action.status} />
                  {item.action.execution?.result?.summary !== undefined && (
                    <p className="muted small">{String(item.action.execution.result.summary)}</p>
                  )}
                </td>
                <td>
                  <span className={`badge status ${STATE_CLASSES[item.undo.state]}`}>{item.undo.state}</span>
                  {item.undo.reason && <p className="muted small">{item.undo.reason}</p>}
                </td>
                {mayDecide && (
                  <td className="nowrap">
                    {item.undo.state === 'possible' && (
                      <button
                        type="button"
                        className="button small"
                        disabled={state.busy}
                        onClick={() => void run(() => api.undo(item.action.id, reason))}
                      >
                        Undo
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {mayDecide && undoable > 0 && (
        <div className="card form-card">
          <label className="field">
            <span>Why undo (goes with every undo action)</span>
            <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="The customer withdrew the request" disabled={state.busy} />
          </label>
          {state.error && (
            <p className="error-note" role="alert">
              {state.error}
            </p>
          )}
          <div className="row">
            <button type="button" className="button danger" disabled={state.busy} onClick={() => void run(() => api.rollback(caseId, reason))}>
              Roll back the case
            </button>
            <span className="muted small">
              Pauses the case's pipeline and undoes {undoable === 1 ? 'the one action' : `all ${undoable} actions`} that can be undone, newest first.
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
