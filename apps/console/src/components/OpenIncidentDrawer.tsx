import type { Case, DeliveryEvent } from '@trimtab/core';
import { caseReference } from '@trimtab/core/domain';
import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { useResource } from '../lib/resource.ts';
import { Drawer } from './ui/Drawer.tsx';
import { Modal } from './ui/Modal.tsx';
import { Switch } from './ui/Primitives.tsx';

export function OpenIncidentDrawer({ open, onClose, recovery }: {
  open: boolean;
  onClose: () => void;
  recovery?: { item: Case; release: DeliveryEvent };
}) {
  const agents = useResource('incident-agents', api.agents);
  const [title, setTitle] = useState(recovery ? `Deployment failed for ${caseReference(recovery.item.number)}` : '');
  const [summary, setSummary] = useState(recovery
    ? `${recovery.release.repo} #${recovery.release.pr} · ${recovery.release.environment} · ${recovery.release.artifact}` : '');
  const [agentId, setAgentId] = useState('');
  const [pause, setPause] = useState(true);
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });

  async function submit(event: FormEvent) {
    event.preventDefault();
    setState({ busy: true, error: null });
    try {
      const opened = await api.openIncident({
        title: title.trim(),
        summary: summary.trim(),
        ...(recovery && { caseIds: [recovery.item.id] }),
        ...(agentId ? { agentId, pauseAgent: pause } : {}),
      });
      onClose();
      window.location.hash = `#/incidents/${opened.id}`;
    } catch (e) {
      setState({ busy: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  const Dialog = recovery ? Modal : Drawer;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Open incident"
      subtitle="Record an operational issue, optionally pause the involved agent, and track containment and postmortem."
      footer={
        <>
          <button type="button" className="button" onClick={onClose} disabled={state.busy}>
            Cancel
          </button>
          <button type="submit" form="open-incident-form" className="button primary" disabled={state.busy || !title.trim()}>
            {state.busy ? 'Opening…' : 'Open incident'}
          </button>
        </>
      }
    >
      <form id="open-incident-form" className="stack" onSubmit={submit}>
        {recovery && <p>Links this incident to {caseReference(recovery.item.number)} · {recovery.item.title}. A rollback requires separate approval.</p>}
        <label className="field">
          <span className="field-label">What is wrong</span>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Clarifier mails the same question twice"
            required
            disabled={state.busy}
          />
        </label>

        <label className="field">
          <span className="field-label">Involved agent (optional)</span>
          <select value={agentId} onChange={(e) => setAgentId(e.target.value)} disabled={state.busy}>
            <option value="">None</option>
            {agents.data?.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.id}
              </option>
            ))}
          </select>
        </label>

        {agentId && (
          <Switch
            checked={pause}
            onChange={setPause}
            disabled={state.busy}
            label={`Pause ${agentId} immediately`}
            description="Stops managed runs and holds approved actions. External workflows may continue without reporting."
          />
        )}

        <label className="field">
          <span className="field-label">What you know so far</span>
          <textarea rows={5} value={summary} onChange={(e) => setSummary(e.target.value)} disabled={state.busy} />
        </label>

        {state.error && (
          <p className="error-note" role="alert">
            {state.error}
          </p>
        )}
      </form>
    </Dialog>
  );
}
