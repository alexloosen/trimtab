import type { IncidentDetail, IncidentSwitch } from '@trimtab/core';
import { incidentReference } from '@trimtab/core/domain';
import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { IncidentStatusBadge } from '../components/badges.tsx';
import { PostmortemSection } from '../components/PostmortemSection.tsx';
import { ErrorNote, PageHeader } from '../components/page.tsx';
import { ActorName, Time } from '../components/values.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { can, useSession } from '../lib/session.ts';

function switchLabel(flipped: IncidentSwitch): string {
  if (flipped.kind === 'agent') return `paused agent ${flipped.agentId}`;
  return flipped.kind === 'pipeline' ? 'paused the pipeline' : 'halted everything';
}

function releaseLabel(flipped: IncidentSwitch): string {
  if (flipped.kind === 'agent') return `Resume agent ${flipped.agentId}`;
  return flipped.kind === 'pipeline' ? 'Resume the pipeline' : 'Lift the halt';
}

/** Adding notes, containing and resolving, for approvers. */
function IncidentActions({ incident }: { incident: IncidentDetail }) {
  const { user } = useSession();
  const { bump } = useRefresh();
  const [note, setNote] = useState('');
  const [resolution, setResolution] = useState('');
  const [release, setRelease] = useState(false);
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  // Lifting a halt is an admin's call (ADR 0014).
  const mayRelease = incident.switch !== null && (incident.switch.kind !== 'halt' || can(user, 'admin'));

  async function run(task: () => Promise<unknown>, then: () => void) {
    setState({ busy: true, error: null });
    try {
      await task();
      then();
      setState({ busy: false, error: null });
      bump();
    } catch (e) {
      setState({ busy: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  return (
    <div className="stack">
      {state.error && (
        <p className="error-note" role="alert">
          {state.error}
        </p>
      )}
      <form
        className="card form-card"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void run(
            () => api.noteIncident(incident.id, note.trim()),
            () => setNote(''),
          );
        }}
      >
        <label className="field">
          <span>Add a note</span>
          <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} required disabled={state.busy} />
        </label>
        <div className="row">
          <button type="submit" className="button" disabled={state.busy}>
            Add note
          </button>
          {incident.status === 'open' && (
            <button
              type="button"
              className="button"
              disabled={state.busy}
              onClick={() =>
                void run(
                  () => api.containIncident(incident.id),
                  () => undefined,
                )
              }
            >
              Mark contained
            </button>
          )}
        </div>
      </form>
      {(incident.status === 'open' || incident.status === 'contained') && (
        <form
          className="card form-card"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            void run(
              () => api.resolveIncident(incident.id, resolution.trim(), mayRelease && release),
              () => setResolution(''),
            );
          }}
        >
          <label className="field">
            <span>What did you do to resolve this incident?</span>
            <textarea rows={3} value={resolution} onChange={(e) => setResolution(e.target.value)} required disabled={state.busy} />
          </label>
          {incident.switch && (
            <p className="hint">
              {mayRelease && release ? 'Resuming permits new work. Held approved actions can run again. Skipped triggers stay skipped.'
                : 'Resolving leaves the current controls unchanged. Review held actions before resuming.'}
            </p>
          )}
          {incident.switch && mayRelease && (
            <label className="check">
              <input type="checkbox" checked={release} onChange={(e) => setRelease(e.target.checked)} disabled={state.busy} />
              <span>{releaseLabel(incident.switch)} when resolving.</span>
            </label>
          )}
          {incident.switch && !mayRelease && <p className="hint">Only an admin can lift the halt; it stays engaged.</p>}
          <div className="row">
            <button type="submit" className="button primary" disabled={state.busy}>
              Resolve incident
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

/** One incident: what happened, what is affected, what was stopped, notes, and its resolution. */
export function IncidentView({ id }: { id: string }) {
  const { user } = useSession();
  const { version } = useRefresh();
  const incident = useResource(`incident:${id}:${version}`, () => api.incident(id), 10000);

  if (incident.error) return <ErrorNote error={incident.error} />;
  if (!incident.data) return <p className="muted">Loading…</p>;
  const data = incident.data;

  return (
    <>
      <p className="breadcrumb">
        <a href="#/incidents">Incidents</a> /
      </p>
      <PageHeader title={data.title}>
        <span className="muted">
          <code>{incidentReference(data.number)}</code> · <IncidentStatusBadge status={data.status} /> · opened <Time iso={data.createdAt} /> by{' '}
          {data.trigger.kind === 'person' ? <ActorName actor={data.openedBy} /> : `the ${data.trigger.kind} rule ${data.trigger.rule}`}
        </span>
      </PageHeader>

      <section className="section">
        <h2>{data.resolved ? 'Review recovery' : data.containedAt ? 'Check the impact before resuming' : 'Contain the incident'}</h2>
        <div className="card message">
          {data.switch && <p><ActorName actor={data.openedBy} /> {switchLabel(data.switch)} when this incident opened.</p>}
          {data.switch?.kind === 'agent' && <a href={`#/agents/${encodeURIComponent(data.switch.agentId)}`}>Check current agent status</a>}
          {data.switch && data.switch.kind !== 'agent' && <p>Check the global controls for the current state. Skipped triggers remain skipped.</p>}
          {data.summary ? <p className="mail-body">{data.summary}</p> : <p className="muted small">No summary.</p>}
          <p className="small">
            {data.agentId && (
              <>
                Agent <code>{data.agentId}</code> ·{' '}
              </>
            )}
            {!data.switch && 'No control was engaged by this incident.'}
            {data.containedAt && (
              <>
                {' '}
                Contained <Time iso={data.containedAt} />.
              </>
            )}
          </p>
          {data.resolved && (
            <p className="small">
              Resolved by <ActorName actor={data.resolved.by} /> <Time iso={data.resolved.at} />:{' '}
              <span className="mail-body">{data.resolved.resolution}</span>
            </p>
          )}
        </div>
      </section>

      {data.links.length > 0 && (
        <section className="section">
          <h2>Affected work</h2>
          <ul className="link-list">
            {data.links.map((link) => (
              <li key={`${link.type}:${link.id}`}>
                <span className="badge">{link.type}</span> <a href={`#/cases/${link.caseId}`}>{link.label}</a>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="section">
        <h2>Notes</h2>
        {data.notes.length === 0 && <p className="muted small">No notes yet.</p>}
        {data.notes.length > 0 && (
          <ol className="pr-events">
            {data.notes.map((note) => (
              <li key={note.id}>
                <p className="small">
                  <strong>
                    <ActorName actor={note.author} />
                  </strong>{' '}
                  <span className="muted">
                    <Time iso={note.createdAt} />
                  </span>
                </p>
                <p className="mail-body">{note.text}</p>
              </li>
            ))}
          </ol>
        )}
      </section>

      {can(user, 'approver') && (
        <section className="section">
          <IncidentActions incident={data} />
        </section>
      )}

      <PostmortemSection incident={data} />
    </>
  );
}
