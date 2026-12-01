import { caseReference } from '@trimtab/core/domain';
import { useState } from 'react';
import { api } from '../api.ts';
import { ActionCard } from '../components/ActionCard.tsx';
import { AgentRuns } from '../components/AgentRuns.tsx';
import { CasePipelineSection } from '../components/CasePipelineSection.tsx';
import { Conversation } from '../components/Conversation.tsx';
import { PullRequests } from '../components/PullRequests.tsx';
import { Timeline } from '../components/Timeline.tsx';
import { UndoSection } from '../components/UndoSection.tsx';
import { StatusBadge, TierBadge } from '../components/badges.tsx';
import { Empty, ErrorNote, PageHeader } from '../components/page.tsx';
import { Tabs } from '../components/ui/Primitives.tsx';
import { ActorName, Time } from '../components/values.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { can, useSession } from '../lib/session.ts';

type CaseTab = 'overview' | 'actions' | 'runs' | 'timeline';

/** One case organized into clean tabs: Overview (waiting decisions + messages + PRs), Actions & Undo, Runs & Pipeline, Timeline. */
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
  const [tab, setTab] = useState<CaseTab>('overview');

  if (detail.error) return <ErrorNote error={detail.error} />;
  if (!detail.data) return <p className="muted">Loading…</p>;

  const allActions = actions.data ?? [];
  const byId = new Map(allActions.map((a) => [a.id, a]));
  const queued = allActions.filter((a) => a.status === 'queued');
  const messageList = messages.data ?? [];
  const prList = pullRequests.data ?? [];
  const runList = runs.data ?? [];
  const auditEntries = audit.data?.entries ?? [];
  const showPipeline = Boolean(casePipeline.data && (pipelineInfo.data?.enabled || casePipeline.data.triggers.length > 0));
  const overviewEmpty = queued.length === 0 && messageList.length === 0 && prList.length === 0;

  return (
    <>
      <p className="breadcrumb">
        <a href="#/cases">Cases</a> /
      </p>
      <PageHeader
        title={detail.data.title}
        subtitle={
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
        }
      />

      {queued.length > 0 && tab !== 'overview' && (
        <div className="callout warn" style={{ marginBottom: 16 }}>
          <div className="row-between">
            <span>
              <strong>
                {queued.length} {queued.length === 1 ? 'action is' : 'actions are'} waiting for a decision
              </strong>{' '}
              on this case.
            </span>
            <button type="button" className="button small primary" onClick={() => setTab('overview')}>
              Review now
            </button>
          </div>
        </div>
      )}

      <div style={{ marginBottom: 20 }}>
        <Tabs
          active={tab}
          onChange={setTab}
          tabs={[
            { id: 'overview', label: 'Overview', count: queued.length > 0 ? queued.length : undefined },
            { id: 'actions', label: 'Actions & Undo', count: allActions.length },
            { id: 'runs', label: 'Runs & Pipeline', count: runList.length },
            { id: 'timeline', label: 'Timeline', count: auditEntries.length },
          ]}
        />
      </div>

      {tab === 'overview' && (
        <div className="stack">
          {queued.length > 0 && (
            <section className="section" style={{ marginTop: 0 }}>
              <h2>Waiting for a decision ({queued.length})</h2>
              <div className="stack">
                {queued.map((action) => (
                  <ActionCard key={action.id} action={action} />
                ))}
              </div>
            </section>
          )}

          {messageList.length > 0 && (
            <section className="section" style={{ marginTop: queued.length > 0 ? undefined : 0 }}>
              <h2>Conversation ({messageList.length})</h2>
              <Conversation messages={messageList} />
            </section>
          )}

          {prList.length > 0 && (
            <section className="section" style={{ marginTop: queued.length === 0 && messageList.length === 0 ? 0 : undefined }}>
              <h2>Pull requests ({prList.length})</h2>
              <PullRequests pullRequests={prList} />
            </section>
          )}

          {overviewEmpty && (
            <Empty title="Nothing waiting for review.">
              Inspect all {allActions.length} actions, start an agent run, or view the full audit timeline using the tabs above.
            </Empty>
          )}
        </div>
      )}

      {tab === 'actions' && (
        <div className="stack">
          <section className="section" style={{ marginTop: 0 }}>
            <h2>Actions</h2>
            {allActions.length === 0 ? (
              <Empty title="No actions yet." />
            ) : (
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
                    {allActions.map((a) => (
                      <tr key={a.id}>
                        <td>
                          <code>{a.type}</code>
                        </td>
                        <td>
                          <a href={`#/agents/${encodeURIComponent(a.agentId)}`}>
                            <code>{a.agentId}</code>
                          </a>
                        </td>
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
        </div>
      )}

      {tab === 'runs' && (
        <div className="stack">
          {showPipeline && casePipeline.data && (
            <section className="section" style={{ marginTop: 0 }}>
              <h2>Pipeline</h2>
              <CasePipelineSection caseId={id} state={casePipeline.data} mayDecide={can(user, 'approver')} />
            </section>
          )}

          <section className="section" style={{ marginTop: showPipeline ? undefined : 0 }}>
            <h2>Agent runs</h2>
            <AgentRuns caseId={id} runs={runList} runner={runner.data} mayDecide={can(user, 'approver')} />
          </section>
        </div>
      )}

      {tab === 'timeline' && (
        <section className="section" style={{ marginTop: 0 }}>
          <h2>Timeline</h2>
          <p className="muted small">Straight from the audit log: who did what, under which policy version.</p>
          {audit.error && <ErrorNote error={audit.error} />}
          {audit.data && <Timeline entries={auditEntries} actions={byId} />}
        </section>
      )}
    </>
  );
}
