import type { Action } from '@trimtab/core';
import { WORKFLOW_WRITE } from '@trimtab/core/domain';
import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { useRefresh } from '../lib/refresh.ts';
import { Json, Time } from './values.tsx';

interface Props {
  action: Action;
  mayRecord: boolean;
  openRuns: () => void;
}

export function EffectRecovery({ action, mayRecord, openRuns }: Props) {
  const { bump } = useRefresh();
  const [outcome, setOutcome] = useState<'observed' | 'absent' | ''>('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const execution = action.execution;
  if (!execution?.reconciliation) return null;
  const { attemptId, reconciliation } = execution;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!mayRecord || busy || !note.trim() || !outcome) return;
    setBusy(true);
    setError('');
    try {
      await api.reconcileAction(action.id, { attemptId, outcome, note: note.trim() });
      bump();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  const pending = reconciliation === 'required';
  return (
    <section className="action-card effect-recovery">
      <h3>{pending ? 'Provider outcome unconfirmed' : reconciliation === 'observed' ? 'Effect observed' : 'Effect absent'}</h3>
      <p><code>{action.type}</code> · {execution.connectorId ?? 'Unknown connector'}
        {execution.startedAt && <> · <Time iso={execution.startedAt} /></>}</p>
      <p className="small">Attempt <code>{attemptId}</code></p>
      {pending ? <>
        <p>{execution.error}</p>
        <details>
          <summary>Check the original request</summary>
          <Json value={{ target: action.target, payload: action.payload }} />
        </details>
        <p>Check the provider’s records before proposing a replacement. Leave this open if the evidence is inconclusive.</p>
        {!mayRecord ? <p className="muted small">An administrator can record the outcome.</p> : action.type === WORKFLOW_WRITE ? (
          <div className="decision-buttons">
            <button type="button" className="button" onClick={openRuns}>Check stopped workflow</button>
          </div>
        ) : (
          <form className="decision" onSubmit={submit}>
            <label className="field">
              Provider outcome
              <select required disabled={busy} value={outcome} onChange={event => {
                const value = event.target.value;
                setOutcome(value === 'observed' || value === 'absent' ? value : '');
              }}>
                <option value="">Choose an outcome</option>
                <option value="observed">The effect occurred</option>
                <option value="absent">The effect did not occur</option>
              </select>
            </label>
            <label className="field">
              Evidence note
              <textarea rows={2} maxLength={500} required value={note} disabled={busy}
                placeholder="Where did you check? Omit secrets and personal data." onChange={event => setNote(event.target.value)} />
            </label>
            <p className="muted small">This records a permanent audit entry. The action stays failed. Nothing is sent again.</p>
            <div className="decision-buttons">
              <button type="submit" className="button primary" disabled={busy || !outcome || !note.trim()}>
                {busy ? 'Recording…' : 'Record outcome'}
              </button>
            </div>
            {error && <p className="error-note" role="alert">{error}</p>}
          </form>
        )}
      </> : <p className="muted small">The action remains failed. See Timeline for the evidence and who verified it.</p>}
    </section>
  );
}
