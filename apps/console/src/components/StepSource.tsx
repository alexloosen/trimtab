import type { CaseHistoryEvent } from '@trimtab/core';
import { Time } from './values.tsx';

export function StepSource({ grant }: { grant?: CaseHistoryEvent }) {
  const source = grant?.source;
  if (!grant || !source) {
    return <p>The external workflow controls the trigger. Its schedule and current ticket conditions are unknown to Trimtab.</p>;
  }
  const { scheduler, intervalMinutes, requiredLabel, excludedLabels, queue, worker } = source;
  return (
    <div className="step-source">
      <dl>
        <div><dt>Schedule</dt><dd>{scheduler} · every {intervalMinutes === 1 ? 'minute' : intervalMinutes + ' minutes'}</dd></div>
        <div><dt>Worker</dt><dd>{worker} · Request {grant.requestRevision}</dd></div>
        <div><dt>Last match</dt><dd>{queue}
          {requiredLabel ? <> required the label <strong>{requiredLabel}</strong></> : ' without a required label'}
        </dd></div>
        {excludedLabels.length > 0 && <div><dt>Blocking labels</dt><dd>{excludedLabels.join(', ')}</dd></div>}
      </dl>
      <p className="muted">Reported by {grant.actor.id} · <Time iso={grant.at} />. Current ticket labels are unknown.</p>
    </div>
  );
}
