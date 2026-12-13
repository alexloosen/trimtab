import type { CasePipeline } from '@trimtab/core';
import { useState } from 'react';
import { api } from '../api.ts';
import { useRefresh } from '../lib/refresh.ts';
import { ActorName, Time } from './values.tsx';

/**
 * Where the pipeline has taken a case (ADR 0012): its stage, every rule that fired and what came of
 * it, and for approvers the switch to pause it. Paused cases start no runs; runs in progress go on.
 */
export function CasePipelineSection({ caseId, state, mayDecide }: { caseId: string; state: CasePipeline; mayDecide: boolean }) {
  const { bump } = useRefresh();
  const [error, setError] = useState<string | null>(null);

  const pending = state.triggers.filter(trigger => trigger.status === 'pending');

  async function toggle() {
    try {
      await (state.paused ? api.resumeCasePipeline(caseId) : api.pauseCasePipeline(caseId));
      bump();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="card message">
      {mayDecide && <p className="small muted">Pausing stops new pipeline runs for this case. Existing runs and external workflows continue.</p>}
      <header className="message-head">
        <span>
          Stage: <strong>{state.stage ?? 'not started'}</strong>
        </span>
        {state.paused && (
          <span className="badge status status-queued" title={state.paused.at}>
            paused by <ActorName actor={state.paused.by} />
          </span>
        )}
        <span className="spacer" />
        {mayDecide && (
          <button type="button" className="button small" onClick={toggle}>
            {state.paused ? 'Resume pipeline' : 'Pause pipeline'}
          </button>
        )}
      </header>
      {error && (
        <p className="error-note" role="alert">
          {error}
        </p>
      )}
      <p>{state.paused
        ? 'Current runs continue. Resuming permits new work. Skipped triggers stay skipped.'
        : pending.length ? 'Waiting for a worker or the current run to finish.' : 'Waiting for the next matching event.'}</p>
      {pending.map(trigger => <p key={trigger.id}>Next · {trigger.rule} → {trigger.proposeType ?? trigger.agentId}</p>)}
      {state.triggers.length === 0 && <p className="muted small">No rule has fired for this case yet.</p>}
      {state.triggers.length > 0 && (
        <details>
          <summary>Pipeline history ({state.triggers.length})</summary>
          <ol className="pr-events">
            {state.triggers.map((trigger) => (
              <li key={trigger.id}>
                <p className="small">
                  <code>{trigger.event}</code> → rule <code>{trigger.rule}</code> →{' '}
                  {trigger.proposeType ? (
                    <>
                      propose <code>{trigger.proposeType}</code> as {trigger.agentId}
                    </>
                  ) : (
                    trigger.agentId
                  )}
                  :{' '}
                  <span
                    className={`badge status ${trigger.status === 'started' ? 'status-executed' : trigger.status === 'pending' ? 'status-queued' : ''}`}
                  >
                    {trigger.status === 'pending'
                      ? 'waits for the current run'
                      : trigger.status === 'started' && trigger.proposeType
                        ? 'proposed'
                        : trigger.status}
                  </span>{' '}
                  <span className="muted">
                    <Time iso={trigger.createdAt} />
                  </span>
                </p>
                {trigger.reason && <p className="muted small">{trigger.reason}</p>}
              </li>
            ))}
          </ol>
        </details>
      )}
    </div>
  );
}
