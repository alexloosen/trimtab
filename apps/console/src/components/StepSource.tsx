import type { CaseHistoryEvent, StepSource as Source, WorkerControl } from '@trimtab/core';
import { Time } from './values.tsx';

const triggerNames = { schedule: 'Scheduled', manual: 'Manual', unknown: 'Trigger unknown' };

export function reportedStart(source: Pick<Source, 'trigger' | 'scheduler' | 'worker'>, revision?: number | null) {
  const { trigger, scheduler, worker } = source;
  return `${triggerNames[trigger]} · ${scheduler} → ${worker}` + (revision ? ' · Request ' + revision : '');
}

export function StepSource({ grant, control }: { grant?: CaseHistoryEvent; control?: WorkerControl }) {
  const source = grant?.source;
  if (!grant || !source) {
    return <p>The external workflow controls the trigger. Its schedule and current ticket conditions are unknown to Trimtab.</p>;
  }
  const { scheduler, trigger, intervalMinutes, requiredLabel, excludedLabels, queue, worker } = source;
  const observation = control?.observation;
  const missing = requiredLabel && observation && !observation.labels.includes(requiredLabel);
  const blocking = excludedLabels.filter(label => observation?.labels.includes(label));
  return (
    <div className="step-source">
      <dl>
        <div><dt>Last trigger</dt><dd>{triggerNames[trigger]} · {scheduler}
          {trigger === 'schedule' && <> · every {intervalMinutes === 1 ? 'minute' : intervalMinutes + ' minutes'}</>}
        </dd></div>
        <div><dt>Worker</dt><dd>{worker} · Request {grant.requestRevision}</dd></div>
        <div><dt>Last match</dt><dd>{queue}
          {requiredLabel ? <> required the label <strong>{requiredLabel}</strong></> : ' without a required label'}
        </dd></div>
        {excludedLabels.length > 0 && <div><dt>Blocking labels</dt><dd>{excludedLabels.join(', ')}</dd></div>}
      </dl>
      <p className="muted">Reported by {grant.actor.id} · <Time iso={grant.at} />.
        {!observation && ' Current ticket labels are unknown.'}</p>
      {observation && <>
        <p>Last label check · Version {observation.version} · <Time iso={observation.at} /></p>
        {missing && <p>Missing required label · <strong>{requiredLabel}</strong></p>}
        {!!blocking.length && <p>Blocking labels at that check · <strong>{blocking.join(', ')}</strong></p>}
        {!missing && !blocking.length && <p>The reported labels matched the rule. Other source conditions remain unknown.</p>}
        {blocking.some(label => label !== control?.lockLabel) && <p>These labels need review at the source.</p>}
      </>}
    </div>
  );
}
