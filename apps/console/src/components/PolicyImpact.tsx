import type { PolicySimulationResult } from '@trimtab/core';
import { useState } from 'react';
import { api } from '../api.ts';
import { ErrorNote } from './page.tsx';

/** Mounted only while the exact draft is validated. Editing discards even a pending replay. */
export function PolicyImpact({ source, version }: { source: string; version: string }) {
  const [limit, setLimit] = useState(100);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  const [result, setResult] = useState<PolicySimulationResult>();

  async function replay() {
    setBusy(true);
    setError(undefined);
    setResult(undefined);
    try {
      const report = await api.simulatePolicy(source, limit);
      if (report.activeVersion !== version) throw new Error('The active policy changed. Compare with the new base before submitting.');
      setResult(report);
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card card-pad stack-sm">
      <h3>Review impact · read-only replay</h3>
      <p className="muted small">
        Compares rules, grants, action budgets and payload scans using recorded proposal facts.
        Live holds, repeat breakers, Shadow Mode and connector execution are excluded.
      </p>
      <div className="row">
        <select aria-label="Actions to replay" value={limit} disabled={busy} onChange={event => {
          setResult(undefined);
          setLimit(Number(event.target.value));
        }}>
          {[50, 100, 250, 500].map(count => <option value={count} key={count}>Last {count} actions</option>)}
        </select>
        <button type="button" className="button" disabled={busy} onClick={() => void replay()}>
          {busy ? 'Replaying…' : 'Simulate impact'}
        </button>
      </div>
      {error && <ErrorNote error={error} />}
      {result && <div className="stack-sm" role="status">
        <strong>{result.newlyAllowed} newly allowed · {result.newlyDenied} newly denied · {result.newlyQueued} newly require approval</strong>
        <p>{result.replayedCount} compared · {result.unchangedCount} unchanged · {result.stricterCount} stricter · {result.looserCount} looser</p>
        {result.incompleteCount > 0 && <details className="callout warn">
          <summary>{result.incompleteCount} incomplete, excluded from comparison</summary>
          {result.incomplete.map(item => (
            <p key={item.actionId}><a href={`#/cases/${item.caseId}`}>{item.type}</a> · {item.reason}</p>
          ))}
        </details>}
        {result.changed.map(item => (
          <details key={item.actionId}>
            <summary>{item.agentId} · {item.type} · {item.current.tier} {item.current.decision} → {item.candidate.tier} {item.candidate.decision}</summary>
            <p>Active · {item.current.reason}</p>
            <p>Draft · {item.candidate.reason}</p>
            <a href={`#/cases/${item.caseId}`}>Open case</a>
          </details>
        ))}
        {(result.incompleteCount > 100 || result.stricterCount + result.looserCount > 100) &&
          <p>Showing up to 100 examples per group.</p>}
      </div>}
    </section>
  );
}
