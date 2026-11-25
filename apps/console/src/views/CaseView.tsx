import { caseReference } from '@trimtab/core/domain';
import { api } from '../api.ts';
import { ActionCard } from '../components/ActionCard.tsx';
import { AgentRuns } from '../components/AgentRuns.tsx';
import { CasePipelineSection } from '../components/CasePipelineSection.tsx';
import { Conversation } from '../components/Conversation.tsx';
import { StatusBadge, TierBadge } from '../components/badges.tsx';
import { ErrorNote, PageHeader } from '../components/page.tsx';
import { PullRequests } from '../components/PullRequests.tsx';
import { Timeline } from '../components/Timeline.tsx';
import { UndoSection } from '../components/UndoSection.tsx';
import { ActorName, Time } from '../components/values.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { can, useSession } from '../lib/session.ts';

/** One case: its conversation, agent runs and pull requests, what waits for a decision, all its actions, and its history from the audit log. */
export function CaseView({ id }: { id: string }) {
  const { version } = useRefresh();
  const { user } = useSession();
  const detail = useResource(`case:${id}:${version}`, () => api.case(id));
  const actions = useResource(`case-actions:${id}:${version}`, () => api.caseActions(id), 5000);
  const audit = useResource(`case-audit:${id}:${version}`, () => api.audit({ caseId: id, limit: 1000 }), 5000);
  const messages = useResource(`case-messages:${id}:${version}`, () => api.caseMessages(id), 10000);
  const runs = useResource(`case-runs:${id}:${version}`, () => api.caseRuns(id), 3000);
  const runner = useResource('runner', api.runner);
  const rollback = useResource(`case-rollback:${id}:${version}`, () => api.rollbackPlan(id), 5000);
  const pipelineInfo = useResource('pipeline', api.pipeline);
  const casePipeline = useResource(`case-pipeline:${id}:${version}`, () => api.casePipeline(id), 3000);
  const pullRequests = useResource(`case-pull-requests:${id}:${version}`, () => api.casePullRequests(id), 10000);

  if (detail.error) return <ErrorNote error={detail.error} />;
  if (!detail.data) return <p className="muted">Loading…</p>;

  const byId = new Map((actions.data ?? []).map((a) => [a.id, a]));
  const queued = (actions.data ?? []).filter((a) => a.status === 'queued');

  return (
    <>
      <p className="breadcrumb">
        <a href="#/cases">Cases</a> /
      </p>
      <PageHeader title={detail.data.title}>
        <span className="muted">
          <code>{caseReference(detail.data.number)}</code> · {detail.data.source ?? 'no source'} · opened <Time iso={detail.data.createdAt} />
          {(detail.data.url || detail.data.externalRef) && (
            <>
              {' · '}
              {detail.data.url ? (
                <a href={detail.data.url} target="_blank" rel="noreferrer">
                  {detail.data.externalRef ?? 'Open the original'}
                </a>
              ) : (
                <code>{detail.data.externalRef}</code>
              )}
            </>
          )}
        </span>
      </PageHeader>

      {messages.data && messages.data.length > 0 && (
        <section className="section">
          <h2>Conversation</h2>
          <Conversation messages={messages.data} />
        </section>
      )}

      {casePipeline.data && (pipelineInfo.data?.enabled || casePipeline.data.triggers.length > 0) && (
        <section className="section">
          <h2>Pipeline</h2>
          <CasePipelineSection caseId={id} state={casePipeline.data} mayDecide={can(user, 'approver')} />
        </section>
      )}

      {runs.data && (runs.data.length > 0 || can(user, 'approver')) && (
        <section className="section">
          <h2>Agent runs</h2>
          <AgentRuns caseId={id} runs={runs.data} runner={runner.data} mayDecide={can(user, 'approver')} />
        </section>
      )}

      {pullRequests.data && pullRequests.data.length > 0 && (
        <section className="section">
          <h2>Pull requests</h2>
          <PullRequests pullRequests={pullRequests.data} />
        </section>
      )}

      {queued.length > 0 && (
        <section className="section">
          <h2>Waiting for a decision</h2>
          <div className="stack">
            {queued.map((action) => (
              <ActionCard key={action.id} action={action} />
            ))}
          </div>
        </section>
      )}

      <section className="section">
        <h2>Actions</h2>
        {actions.data?.length === 0 && <p className="muted">No actions yet.</p>}
        {actions.data && actions.data.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Action</th>
                  <th>Agent</th>
                  <th>Tier</th>
                  <th>Status</th>
                  <th>Decided by</th>
                </tr>
              </thead>
              <tbody>
                {actions.data.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <code>{a.type}</code>
                    </td>
                    <td>{a.agentId}</td>
                    <td>
                      <TierBadge tier={a.riskTier} />
                    </td>
                    <td>
                      <StatusBadge status={a.status} />
                    </td>
                    <td>{a.decision ? <ActorName actor={a.decision.by} /> : <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {rollback.data && rollback.data.length > 0 && (
        <section className="section">
          <h2>Undoing</h2>
          <UndoSection caseId={id} items={rollback.data} mayDecide={can(user, 'approver')} />
        </section>
      )}

      <section className="section">
        <h2>Timeline</h2>
        <p className="muted small">Straight from the audit log: who did what, under which policy version.</p>
        {audit.error && <ErrorNote error={audit.error} />}
        {audit.data && <Timeline entries={audit.data.entries} actions={byId} />}
      </section>
    </>
  );
}
