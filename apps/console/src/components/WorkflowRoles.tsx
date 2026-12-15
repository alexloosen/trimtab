import type { Action, CaseHistoryEvent, ExternalRun, PipelineTrigger } from '@trimtab/core';

/** A workflow can play more than one role. Each entry needs its own evidence. */
export function WorkflowRoles({ actions, runs, events, triggers, paused }: {
  actions: Action[];
  runs: ExternalRun[];
  events: CaseHistoryEvent[];
  triggers: PipelineTrigger[];
  paused: boolean;
}) {
  const starts = new Map<string, CaseHistoryEvent>();
  const connections = new Set<string>();
  for (const event of events) {
    if (event.source && event.step) starts.set(event.step, event);
    if (event.connection) connections.add(event.connection);
  }
  for (const run of runs) {
    if (run.origin?.kind === 'connection') connections.add(run.origin.name);
  }
  const rules = new Map<string, PipelineTrigger>();
  for (const trigger of triggers) {
    const earlier = rules.get(trigger.rule);
    if (!earlier || trigger.createdAt > earlier.createdAt) rules.set(trigger.rule, trigger);
  }
  const routes = new Map<string, string>();
  for (const { type, configuredExecutor: executor } of actions) {
    if (!executor) continue;
    const label = executor.mode === 'unavailable' ? 'Unavailable'
      : executor.mode === 'simulated' ? 'Simulated · No provider write'
      : executor.id === 'n8n' ? 'n8n webhook · Called by Trimtab after authorization'
      : executor.mode === 'internal' ? 'Handled in Trimtab' : executor.id ?? 'Executor unknown';
    routes.set(type, label);
  }
  const observed = actions.filter(a => a.execution && a.status === 'executed');
  if (!starts.size && !connections.size && !rules.size && !runs.length && !actions.length) return null;
  return (
    <details className="small workflow-roles">
      <summary>Workflow roles</summary>
      <dl>
        {[...starts].map(([step, event]) => <div key={step}>
          <dt>Reported start · {step}</dt>
          <dd>{event.source?.scheduler} {event.source?.trigger === 'schedule' ? 'scheduled' :
            event.source?.trigger === 'manual' ? 'received a manual start for' : 'reported'} {event.source?.worker}.
            {' '}Trimtab checked the request before the worker started.</dd>
        </div>)}
        {!starts.size && runs.length > 0 && <div><dt>External starts</dt><dd>Upstream scheduler unknown.</dd></div>}
        {[...connections].map(name => <div key={name}>
          <dt>Reporting connection</dt><dd>{name} receives workflow reports. It cannot launch an agent.</dd>
        </div>)}
        {[...rules.values()].map(rule => <div key={rule.rule}>
          <dt>Trimtab rule · {rule.rule}</dt>
          <dd>{rule.event} → {rule.proposeType ? 'Proposes ' + rule.proposeType : 'Requests ' + rule.agentId}
            {' · '}{rule.status}{paused && ' · Pipeline now paused'}</dd>
        </div>)}
        {[...routes].map(([type, route]) => <div key={type}>
          <dt>Configured · {type}</dt><dd>{route}</dd>
        </div>)}
        {actions.length > 0 && !routes.size && <div><dt>Configured executor</dt><dd>Unknown</dd></div>}
        {observed.length > 0 && <div>
          <dt>Recorded outcomes</dt>
          <dd>{[...new Set(observed.map(action => [action.type, action.execution?.connectorId ?? 'Unknown executor',
            events.find(event => event.kind === 'action.executed' && event.subjectId === action.id)?.mode].filter(Boolean).join(' · ')))].join(', ')}</dd>
        </div>}
      </dl>
      <p className="muted">An executor handles a specific action. Its presence says nothing about other schedules.
        Check Work history for who proposed, approved and carried out each change.</p>
    </details>
  );
}
