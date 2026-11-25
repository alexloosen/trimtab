import type { Action } from '@trimtab/core';
import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { useResource } from '../lib/resource.ts';
import { ErrorNote } from './page.tsx';
import { PolicyDiff } from './PolicyDiff.tsx';

/**
 * An editor for a new policy version (ADR 0019): the whole YAML, with what changes shown as it is
 * typed. `propose` sends it, from the Policy page or as an incident's follow-up; the person then
 * lands on the change's case.
 */
export function ProposeChangeForm({
  onCancel,
  propose,
}: {
  onCancel: () => void;
  propose: (source: string, summary: string) => Promise<Action>;
}) {
  const active = useResource('policy-active-source', async () => {
    const [newest] = await api.policyVersions();
    return newest ? api.policyVersion(newest.seq) : null;
  });
  const [source, setSource] = useState<string | null>(null);
  const [summary, setSummary] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (active.error) return <ErrorNote error={active.error} />;
  if (active.data === undefined) return <p className="muted">Loading…</p>;
  if (active.data === null) return <p className="hint">No policy is active yet.</p>;
  const base = active.data;
  const text = source ?? base.source;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const action = await propose(text, summary.trim());
      window.location.hash = `#/cases/${action.caseId}`;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <form className="policy-change-form" onSubmit={submit}>
      <label className="field">
        What changes and why
        <input id="policy-summary" value={summary} onChange={(event) => setSummary(event.target.value)} required maxLength={2000} disabled={busy} />
      </label>
      <label className="field">
        <span>
          New policy, based on version {base.seq} <code className="policy-version">{base.version}</code>
        </span>
        <textarea
          id="policy-source"
          className="code"
          rows={18}
          wrap="off"
          spellCheck={false}
          value={text}
          onChange={(event) => setSource(event.target.value)}
          disabled={busy}
        />
      </label>
      <PolicyDiff before={base.source} after={text} label={`Compared with version ${base.seq}`} />
      <div className="decision-buttons">
        <button type="submit" className="button primary" disabled={busy || text === base.source || summary.trim() === ''}>
          {busy ? 'Proposing…' : 'Propose'}
        </button>
        <button type="button" className="button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
      {error && (
        <p className="error-note" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
