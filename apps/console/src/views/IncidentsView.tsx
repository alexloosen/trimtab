import { incidentReference } from '@trimtab/core/domain';
import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { IncidentStatusBadge } from '../components/badges.tsx';
import { Empty, ErrorNote, PageHeader } from '../components/page.tsx';
import { ActorName, Time } from '../components/values.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { can, useSession } from '../lib/session.ts';

function OpenIncidentForm() {
  const agents = useResource('incident-agents', api.agents);
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [agentId, setAgentId] = useState('');
  const [pause, setPause] = useState(true);
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });

  async function submit(event: FormEvent) {
    event.preventDefault();
    setState({ busy: true, error: null });
    try {
      const opened = await api.openIncident({ title: title.trim(), summary: summary.trim(), ...(agentId ? { agentId, pauseAgent: pause } : {}) });
      window.location.hash = `#/incidents/${opened.id}`;
    } catch (e) {
      setState({ busy: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  return (
    <form className="card form-card" onSubmit={submit}>
      <div className="form-grid">
        <label className="field wide-field">
          <span>What is wrong</span>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Clarifier mails the same question twice"
            required
            disabled={state.busy}
          />
        </label>
        <label className="field">
          <span>Agent (optional)</span>
          <select value={agentId} onChange={(e) => setAgentId(e.target.value)} disabled={state.busy}>
            <option value="">None</option>
            {agents.data?.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.id}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="field">
        <span>What you know so far</span>
        <textarea rows={3} value={summary} onChange={(e) => setSummary(e.target.value)} disabled={state.busy} />
      </label>
      {agentId && (
        <label className="check">
          <input type="checkbox" checked={pause} onChange={(e) => setPause(e.target.checked)} disabled={state.busy} />
          <span>Pause {agentId} now: its runs stop and its approved actions wait until the incident is resolved.</span>
        </label>
      )}
      {state.error && (
        <p className="error-note" role="alert">
          {state.error}
        </p>
      )}
      <div className="row">
        <button type="submit" className="button primary" disabled={state.busy}>
          {state.busy ? 'Opening…' : 'Open incident'}
        </button>
      </div>
    </form>
  );
}

/** Incidents, newest first (ADR 0015); approvers open them here, circuit breakers open them on their own. */
export function IncidentsView() {
  const { user } = useSession();
  const { version } = useRefresh();
  const incidents = useResource(`incidents:${version}`, () => api.incidents(), 10000);

  return (
    <>
      <PageHeader title="Incidents">
        <span className="muted">When something went wrong: what happened, what was stopped, and how it was resolved.</span>
      </PageHeader>
      {incidents.error && <ErrorNote error={incidents.error} />}
      {incidents.data?.length === 0 && <Empty title="No incidents." />}
      {incidents.data && incidents.data.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Incident</th>
                <th>Status</th>
                <th>Agent</th>
                <th>Opened</th>
              </tr>
            </thead>
            <tbody>
              {incidents.data.map((incident) => (
                <tr key={incident.id}>
                  <td className="wide">
                    <a href={`#/incidents/${incident.id}`}>
                      <code>{incidentReference(incident.number)}</code> {incident.title}
                    </a>
                  </td>
                  <td>
                    <IncidentStatusBadge status={incident.status} />
                  </td>
                  <td>{incident.agentId ?? <span className="muted">—</span>}</td>
                  <td className="muted nowrap">
                    <Time iso={incident.createdAt} /> by{' '}
                    {incident.trigger.kind === 'person' ? <ActorName actor={incident.openedBy} /> : `${incident.trigger.kind} ${incident.trigger.rule}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {can(user, 'approver') && (
        <section className="section">
          <h2>Open an incident</h2>
          <OpenIncidentForm />
        </section>
      )}
    </>
  );
}
