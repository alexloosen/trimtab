import type { Action, AgentRun, CaseHistoryEvent, ExternalRun, PipelineTrigger, PullRequest } from '@trimtab/core';
import { useState } from 'react';
import { isWorkerAction } from '@trimtab/core/domain';
import { ProposedContent } from './ActionFields.tsx';
import { reportedStart, StepSource } from './StepSource.tsx';
import { AgentsIcon, CheckIcon, WorkflowIcon, XIcon } from './ui/Icons.tsx';

const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const clock = new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium' });

interface Sources {
  actions: Map<string, Action>;
  runs: Map<string, AgentRun>;
  external: Map<string, ExternalRun>;
  starts: Map<string, CaseHistoryEvent>;
  triggers: Map<string | null, PipelineTrigger>;
  proposals: Map<string, PipelineTrigger>;
  pulls: Map<string, PullRequest>;
}

const decisions = new Set<CaseHistoryEvent['kind']>([
  'action.proposed',
  'action.approved', 'action.rejected', 'action.approval_recorded', 'action.amended',
  'pull_request.review', 'pull_request.comment', 'external_run.reconciled',
  'pipeline.paused', 'pipeline.resumed', 'external_step.held', 'external_step.resumed', 'case.restarted', 'agent.run_finished',
  'case.note',
]);

const actionNames: Record<string, string> = {
  'worker.stop': 'Request worker stop', 'worker.release_lock': 'Release source lock',
  'mail.send': 'Send email', 'mail.draft': 'Draft email', 'git.push': 'Push changes',
  'github.pr.publish': 'Publish pull request',
  'pr.open': 'Open pull request', 'pr.merge': 'Merge pull request', 'github.pr.merge': 'Merge pull request',
  'pr.comment': 'Comment on pull request', 'pr.review': 'Review pull request',
  'issue.comment': 'Comment on issue', 'issue.close': 'Close issue', 'ticket.comment': 'Comment on ticket',
  'plan.propose': 'Propose plan', 'plan.review': 'Review plan', 'policy.change': 'Change policy',
};

function actionName(action: Action) {
  return Object.hasOwn(actionNames, action.type) ? actionNames[action.type] : action.type;
}

type HistoryItem = CaseHistoryEvent | { kind: 'proposal'; at: string; action: Action };

/** Some clients only submit proposals. A proposal timestamp proves neither launch time nor scheduler.
 * Preserve audit sequence and never infer missing links from a truncated list of external attempts. */
function withDirectProposals(events: CaseHistoryEvent[], actions: Map<string, Action>): HistoryItem[] {
  if (events.some(event => event.kind === 'external_run.reported' || event.kind === 'action.proposed')) return events;
  const direct = [...actions.values()]
    .filter(action => action.runId === null && !action.requestedBy)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  if (!direct.length) return events;
  const items: HistoryItem[] = [];
  let index = 0;
  function addProposalsThrough(time: number) {
    let action = direct[index];
    while (action && Date.parse(action.createdAt) <= time) {
      items.push({ kind: 'proposal', at: action.createdAt, action });
      index++;
      action = direct[index];
    }
  }
  for (const event of events) {
    if (event.kind !== 'case.opened') addProposalsThrough(Date.parse(event.at));
    items.push(event);
  }
  addProposalsThrough(Infinity);
  return items;
}

function DirectProposal({ action }: { action: Action }) {
  const instant = new Date(action.createdAt);
  return (
    <li>
      <span className="history-mark" aria-hidden="true"><AgentsIcon size={14} /></span>
      <div className="history-entry">
        <time dateTime={action.createdAt} title={instant.toLocaleString()}>{clock.format(instant)}</time>
        <strong>{action.agentId} · Proposed · {actionName(action)}</strong>
        <div className="small muted">No run reported. Start time and trigger unknown.</div>
      </div>
    </li>
  );
}

const labels = {
  'case.opened': 'Opened case', 'case.restarted': 'Restarted case', 'case.note': 'Steering note',
  'case.closed': 'Closed case', 'case.reopened': 'Reopened case',
  'pipeline.paused': 'Paused Trimtab pipeline', 'pipeline.resumed': 'Resumed Trimtab pipeline',
  'external_run.reconciled': 'Confirmed worker stopped',
  'worker_command.requested': 'Command ready for worker', 'worker_command.acknowledged': 'Worker acknowledged command',
  'worker_command.confirmed': 'Worker confirmed outcome', 'worker_command.declined': 'Worker declined command',
  'worker_command.unconfirmed': 'Attempt ended without a stop receipt',
  'external_step.held': 'Paused new starts', 'external_step.resumed': 'Resumed new starts',
  'action.approved': 'Approved', 'action.rejected': 'Rejected', 'action.amended': 'Edited proposal',
  'action.approval_recorded': 'First approval', 'action.executed': 'Executed', 'action.failed': 'Execution failed',
  'pull_request.review': 'Reviewed PR', 'pull_request.comment': 'Commented on PR', 'pull_request.merged': 'PR merged',
};

function managedSource(runId: string, sources: Sources) {
  const run = sources.runs.get(runId);
  const trigger = sources.triggers.get(runId);
  const rule = trigger?.rule ?? run?.trigger?.rule;
  const origin = rule ? [trigger?.event, 'rule ' + rule].filter(Boolean).join(' → ')
    : run?.startedBy ? 'Started by ' + run.startedBy.id : 'Start source unavailable';
  return [origin, run?.runtime, run?.model].filter(Boolean).join(' · ');
}

function describe(event: CaseHistoryEvent, sources: Sources) {
  const { kind, subjectId, actor, agent, stage, status } = event;
  if (kind === 'action.proposed') {
    const action = sources.actions.get(subjectId);
    if (action && isWorkerAction(action.type)) {
      return { title: actionName(action) + ' · ' + String(action.target.step),
        detail: actor.id + ' · ' + String(action.target.executionId) + ' · ' + action.reason };
    }
    const title = [action?.agentId ?? actor.id, 'Proposed', action && actionName(action)].filter(Boolean).join(' · ');
    if (action?.runId) return { title, detail: 'Managed by Trimtab · ' + managedSource(action.runId, sources) };
    const trigger = sources.proposals.get(subjectId);
    if (trigger) return { title, detail: 'Trimtab rule ' + trigger.rule + ' · ' + trigger.event };
    const start = event.externalRunId ? sources.starts.get(event.externalRunId) : undefined;
    return {
      title,
      detail: start?.executionId
        ? <>From {start.executionUrl
          ? <a href={start.executionUrl} target="_blank" rel="noreferrer">{start.executionId}</a>
          : start.executionId}{start.requestRevision && <> · Request {start.requestRevision}</>}</>
        : event.externalRunId ? 'Linked execution unavailable.' : 'No run reported. Start time and trigger unknown.',
    };
  }
  if (kind === 'external_run.reported') {
    const run = sources.external.get(subjectId);
    const attempt = event.attempt ?? run?.attempt;
    const origin = [event.connection ?? event.workflowId ?? run?.details?.workflowId, event.executionId ?? run?.executionId,
      attempt && attempt > 1 && 'attempt ' + attempt].filter(Boolean).join(' · ');
    const link = event.executionUrl ?? run?.executionUrl;
    const outcome = status === 'running' ? (stage ?? 'Started') : [status, stage].filter(Boolean).join(' · ');
    const source = event.source;
    const runtime = agent && [event.runtime, event.model].filter(Boolean).join(' · ');
    return {
      title: source ? reportedStart(source, event.requestRevision)
        : (agent ?? 'Workflow') + ' · ' + outcome,
      detail: <>{runtime && <>{runtime} · </>}Reported by {actor.id}{origin && <> · {link
        ? <a href={link} target="_blank" rel="noreferrer">{origin}</a> : origin}</>}</>,
    };
  }
  if (kind === 'agent.run_started' || kind === 'agent.run_finished') {
    const run = sources.runs.get(subjectId);
    return {
      title: (agent ?? run?.agentId ?? 'Agent') + ' · ' + (kind === 'agent.run_started' ? 'Started' : status?.replaceAll('_', ' ') ?? 'Finished'),
      detail: ['Trimtab', status === 'cancelled' && actor.type === 'human' && 'Cancelled by ' + actor.id,
        managedSource(subjectId, sources)].filter(Boolean).join(' · '),
    };
  }
  if (kind === 'worker_command.requested' || kind === 'worker_command.acknowledged' ||
      kind === 'worker_command.confirmed' || kind === 'worker_command.declined' || kind === 'worker_command.unconfirmed') {
    const outcome = event.mode === 'release_lock' ? 'Lock repair' : 'Stop';
    const start = sources.starts.get(subjectId);
    return { title: outcome + ' · ' + labels[kind],
      detail: [actor.id, event.step, start?.executionId, start?.requestRevision && 'Request ' + start.requestRevision].filter(Boolean).join(' · ') };
  }
  const action = sources.actions.get(subjectId);
  const pull = sources.pulls.get(subjectId);
  const decision = event.verdict === 'changes_requested' ||
    (kind === 'action.rejected' && action?.type === 'github.pr.merge' && actor.type === 'human' && event.comment) ? 'Changes requested'
    : kind === 'action.executed' && action && isWorkerAction(action.type) ? 'Authorized for delivery'
    : kind === 'pull_request.review' && event.verdict
    ? 'PR review · ' + event.verdict.replaceAll('_', ' ') : labels[kind];
  const what = action ? actionName(action) : pull ? '#' + pull.number : event.step;
  const revision = event.revision ? 'Revision ' + event.revision : '';
  const connector = event.mode && action?.execution?.connectorId;
  const webhook = kind === 'action.executed' && event.mode === 'real' && connector === 'n8n';
  const by = actor.type === 'human' ? actor.id : actor.type + ' · ' + actor.id;
  return {
    title: [decision, what].filter(Boolean).join(' · '),
    detail: [webhook ? 'Trimtab called the n8n webhook after authorization' : by, revision,
      action && 'Proposed by ' + action.agentId, !webhook && connector && 'Executor ' + connector,
      event.mode].filter(Boolean).join(' · '),
  };
}

function Milestone({ event, sources }: { event: CaseHistoryEvent; sources: Sources }) {
  const { title, detail } = describe(event, sources);
  const action = sources.actions.get(event.subjectId);
  const failed = event.kind === 'action.failed' || event.kind === 'action.rejected' ||
    ['failed', 'timed_out', 'interrupted'].includes(event.status ?? '');
  const human = event.actor.type === 'human';
  const Icon = failed ? XIcon : human && decisions.has(event.kind) ? CheckIcon : event.agent ? AgentsIcon : WorkflowIcon;
  const instant = new Date(event.at);
  return (
    <li className={failed ? 'history-failed' : human ? 'history-person' : ''}>
      <span className="history-mark" aria-hidden="true"><Icon size={14} /></span>
      <div className="history-entry">
        <time dateTime={event.at} title={instant.toLocaleString()}>{clock.format(instant)}</time>
        <strong>{title}</strong>
        <div className="small muted">{detail}</div>
        {event.source && <details className="small">
          <summary>Why this ticket?</summary>
          <StepSource grant={event} />
          <p>Trimtab granted the {event.step} step. The workflow did not identify a requester.</p>
        </details>}
        {event.comment && <p className="history-note">{event.comment}</p>}
        {action && <details className="small">
          <summary>View proposal</summary>
          {event.revision && event.revision !== action.revision
            ? <p>This proposal has since changed. See the audit timeline for the earlier revision.</p>
            : <><p>{action.reason}</p><ProposedContent target={action.target} payload={action.payload} /></>}
        </details>}
      </div>
    </li>
  );
}

export function WorkHistory({ events, unavailable, userId, actions, runs, external, triggers, pulls }: {
  events?: CaseHistoryEvent[];
  unavailable: boolean;
  userId: string;
  actions: Map<string, Action>;
  runs: AgentRun[];
  external: ExternalRun[];
  triggers: PipelineTrigger[];
  pulls: PullRequest[];
}) {
  const [filter, setFilter] = useState<'all' | 'people' | 'mine'>('all');
  const [expanded, setExpanded] = useState(false);
  const people = events?.filter(event => event.actor.type === 'human' && decisions.has(event.kind)) ?? [];
  const mine = people.filter(event => event.actor.id === userId);
  const filtered = filter === 'mine' ? mine : filter === 'people' ? people
    : events && !external.length && !unavailable ? withDirectProposals(events, actions) : events ?? [];
  const visible = expanded ? filtered : filtered.slice(-8);
  const days = new Map<string, HistoryItem[]>();
  for (const event of visible) {
    const day = date.format(new Date(event.at));
    if (!days.has(day)) days.set(day, []);
    days.get(day)?.push(event);
  }
  const sources = {
    actions, runs: new Map(runs.map(run => [run.id, run])), external: new Map(external.map(run => [run.id, run])),
    proposals: new Map(triggers.flatMap(trigger => trigger.actionId ? [[trigger.actionId, trigger]] : [])),
    starts: new Map(events?.filter(event => event.kind === 'external_run.reported').reverse().map(event => [event.subjectId, event])),
    triggers: new Map(triggers.map(trigger => [trigger.runId, trigger])), pulls: new Map(pulls.map(pull => [pull.id, pull])),
  };
  return (
    <section className="card card-pad work-history" aria-label="Work history">
      <h2>Work history</h2>
      <div className="history-filters" role="group" aria-label="Show history">
        {([['all', 'All activity'], ['people', 'Decisions'], ['mine', 'My decisions (' + mine.length + ')']] as const).map(([id, label]) =>
          <button key={id} type="button" aria-pressed={filter === id} onClick={() => { setFilter(id); setExpanded(false); }}>
            {label}
          </button>)}
      </div>
      {unavailable && <p role="alert" className="callout warn">Work history unavailable. Previously loaded events may be out of date.</p>}
      {!events && !unavailable && <p role="status">Loading history…</p>}
      {events && !unavailable && !filtered.length && <p className="muted small">{filter === 'mine'
        ? 'You have no recorded decisions on this case.' : filter === 'people' ? 'No human decisions yet.' : 'No activity recorded yet.'}</p>}
      {filtered.length > 8 && <button className="button small" onClick={() => setExpanded(!expanded)}>
        {expanded ? 'Show latest 8' : 'Show ' + (filtered.length - 8) + ' earlier events'}
      </button>}
      {[...days].map(([day, items]) => (
        <div key={day}>
          <h3 className="history-day">{day}</h3>
          <ol>{items.map(item => item.kind === 'proposal'
            ? <DirectProposal key={item.action.id} action={item.action} />
            : <Milestone key={item.seq} event={item} sources={sources} />)}</ol>
        </div>
      ))}
    </section>
  );
}
