import { POSTMORTEM_SECTIONS, type IncidentDetail, type PostmortemText } from '@trimtab/core/domain';
import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { can, useSession } from '../lib/session.ts';
import { ErrorNote } from './page.tsx';
import { ActorName, Time } from './values.tsx';

/**
 * What an incident taught: once it is resolved, approvers write its postmortem, which makes it
 * reviewed. Admins can propose a policy change as a follow-up at any time; it is linked to the incident.
 */
export function PostmortemSection({ incident }: { incident: IncidentDetail }) {
  const { user } = useSession();
  return (
    <section className="section">
      <h2>Postmortem</h2>
      {incident.postmortem ? (
        <WrittenPostmortem incident={incident} />
      ) : incident.status === 'resolved' && can(user, 'approver') ? (
        <PostmortemForm incidentId={incident.id} />
      ) : (
        <p className="muted small">{incident.status === 'resolved' ? 'Not written yet.' : 'Written once the incident is resolved.'}</p>
      )}
      {can(user, 'admin') && <PolicyFollowUp incidentId={incident.id} />}
    </section>
  );
}

function WrittenPostmortem({ incident }: { incident: IncidentDetail }) {
  const postmortem = incident.postmortem;
  if (!postmortem) return null;
  return (
    <div className="card message postmortem">
      <p className="small muted">
        Written by <ActorName actor={postmortem.writtenBy} /> <Time iso={postmortem.writtenAt} /> ·{' '}
        <a href={`/api/incidents/${incident.id}/postmortem.md`} download>
          Download as Markdown
        </a>
      </p>
      {POSTMORTEM_SECTIONS.map(({ key, title }) => (
        <div key={key}>
          <h3>{title}</h3>
          {postmortem[key] ? <p className={key === 'timeline' ? 'mail-body code-text' : 'mail-body'}>{postmortem[key]}</p> : <p className="muted small">—</p>}
        </div>
      ))}
    </div>
  );
}

function PostmortemForm({ incidentId }: { incidentId: string }) {
  const { bump } = useRefresh();
  const draft = useResource(`postmortem-draft:${incidentId}`, () => api.postmortemDraft(incidentId));
  const [edited, setEdited] = useState<Partial<PostmortemText>>({});
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  if (draft.error) return <ErrorNote error={draft.error} />;
  if (!draft.data) return <p className="muted">Loading…</p>;
  const text: PostmortemText = { ...draft.data, ...edited };

  async function submit(event: FormEvent) {
    event.preventDefault();
    setState({ busy: true, error: null });
    try {
      await api.writePostmortem(incidentId, text);
      bump();
    } catch (e) {
      setState({ busy: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  return (
    <form className="card form-card stack" onSubmit={submit}>
      <p className="muted small">Drafted from the incident and the audit log. Rewrite it into what a newcomer should learn; summary and cause are required.</p>
      {POSTMORTEM_SECTIONS.map(({ key, title, hint }) => (
        <label key={key} className="field">
          <span>
            {title} <span className="muted small">{hint}</span>
          </span>
          <textarea
            className={key === 'timeline' ? 'code' : undefined}
            rows={key === 'timeline' ? 8 : 3}
            wrap={key === 'timeline' ? 'off' : undefined}
            value={text[key]}
            onChange={(event) => setEdited({ ...edited, [key]: event.target.value })}
            required={key === 'summary' || key === 'cause'}
            disabled={state.busy}
          />
        </label>
      ))}
      {state.error && (
        <p className="error-note" role="alert">
          {state.error}
        </p>
      )}
      <div className="row">
        <button type="submit" className="button primary" disabled={state.busy}>
          {state.busy ? 'Saving…' : 'Save postmortem'}
        </button>
        <span className="muted small">Saving marks the incident reviewed; the text can't be changed afterwards.</span>
      </div>
    </form>
  );
}

function PolicyFollowUp({ incidentId }: { incidentId: string }) {
  return (
    <p>
      <a className="button" href={`#/policy?edit=rules&incident=${encodeURIComponent(incidentId)}`}>Propose a policy change</a>{' '}
      <span className="muted small">The proposal stays linked to this incident and needs independent approval.</span>
    </p>
  );
}
