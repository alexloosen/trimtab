import type { Action, CaseHistoryEvent, StepControl, StepOutlook } from '@trimtab/core';
import { isExternalRunActive } from '@trimtab/core/domain';
import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { Modal } from './ui/Modal.tsx';
import { useToast } from './ui/Toast.tsx';
import { StepSource } from './StepSource.tsx';
import { WorkerControls } from './WorkerControls.tsx';

function ClaimExplanation({ outlook }: { outlook: StepOutlook }) {
  const { same, next, status, unresolved, revision } = outlook;
  return <p>Request {revision} {same === 'already_completed' ? 'is complete and stays protected.'
    : same === 'already_running' ? 'already has a worker.' : 'cannot run again.'}
    {' '}{next === 'start' ? 'A newer request can pass the previous-work check.'
      : isExternalRunActive(status) ? 'A newer request must wait for the outcome.'
      : unresolved ? 'Resolve the linked actions before another start.' : 'Reconcile the previous outcome first.'}</p>;
}

export function StepControls({ caseId, steps, events, outlook, actions, ticketUrl, canChange, onSaved }: {
  caseId: string;
  steps: StepControl[];
  events: CaseHistoryEvent[];
  outlook?: StepOutlook[];
  actions: Action[];
  ticketUrl: string | null;
  canChange: boolean;
  onSaved: () => void;
}) {
  const toast = useToast();
  // Keep the version the person actually reviewed, even if a refresh brings in a newer one.
  const [selected, setSelected] = useState<StepControl>();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!steps.length) return null;
  const changed = selected && !steps.some(step => step.step === selected.step && step.version === selected.version);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!selected || !canChange || changed || busy || !reason.trim()) return;
    setBusy(true);
    try {
      const { step, version, held } = selected;
      const result = await api.changeStepControl(caseId, { step, version, held: !held, reason: reason.trim() });
      toast.success((result.held ? 'New starts paused for ' : 'New starts allowed for ') + (selected.name ?? step) + '.');
      setSelected(undefined);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Check the current state before retrying.');
      onSaved();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="step-controls">
      {steps.map(step => {
        const current = outlook?.find(item => item.step === step.step);
        const grant = events.findLast(event => event.kind === 'external_run.reported' && event.step === step.step &&
          (!current || event.subjectId === current.runId));
        const source = grant?.executionUrl ?? ticketUrl;
        const release = current?.control?.release;
        const repairing = release?.state === 'requested' || release?.state === 'acknowledged';
        const controls = current && { caseId, actions, outlook: current, held: step.held, holdVersion: step.version, canChange, onSaved };
        return (
          <div key={step.step}>
            <div className="row-between">
              <div className="small">
                <strong>{step.name ?? step.step}</strong> · {step.held
                  ? <span className="step-held">New starts paused · {step.reason}</span>
                  : 'Checks with Trimtab before starting'}
              </div>
              <div className="row">
                {controls && <WorkerControls key={controls.outlook.runId} {...controls} />}
                {canChange && !repairing && <button className="button small" onClick={() => {
                  setReason('');
                  setError('');
                  setSelected(step);
                }}>{step.held ? 'Resume' : 'Pause'} new starts</button>}
              </div>
            </div>
            {(grant?.source || current) && <details className="small">
              <summary>What happens on the next poll?</summary>
              {step.held ? <p>Trimtab will block new starts. Current runs and pending actions can continue.</p>
                : !current && <p>Only a new request can start, once Trimtab has checked the previous outcome.</p>}
              {current && <ClaimExplanation outlook={current} />}
              <StepSource grant={grant} control={current?.control} />
              {current && isExternalRunActive(current.status) && !current.control?.canStop &&
                <p>No stop channel for this attempt. Check the source execution.</p>}
              {controls && <WorkerControls key={controls.outlook.runId} {...controls} repair />}
              {!current?.control?.lockLabel && !!grant?.source?.excludedLabels.length &&
                <p>Only the source can change these labels. Trimtab has no versioned lock to release.</p>}
              {source && /^https?:\/\//i.test(source) && <a href={source} target="_blank" rel="noreferrer">
                {grant?.executionUrl ? 'Inspect source execution' : 'Inspect source ticket'}</a>}
            </details>}
          </div>
        );
      })}
      {selected && <Modal open onClose={() => !busy && setSelected(undefined)}
        title={(selected.held ? 'Resume' : 'Pause') + ' new starts for ' + (selected.name ?? selected.step) + '?'}>
        <form className="stack" onSubmit={submit}>
          <p>{selected.held
            ? 'The next eligible poll can start work on this case. Completed work stays protected. Resuming does not retry failed work.'
            : 'Trimtab will refuse new requests to start this step on this case, even if the source ticket stays eligible.'}</p>
          <p>Current runs, pending actions and other steps continue. The source ticket stays unchanged.</p>
          <label className="field">
            <span>Reason for this change</span>
            <textarea required maxLength={500} rows={3} value={reason} onChange={event => setReason(event.target.value)} />
          </label>
          {changed || !canChange ? <p role="alert">The step changed or is unavailable. Close this dialog and check again.</p>
            : error && <p className="error-note" role="alert">{error}</p>}
          <div className="row">
            <button type="button" className="button" disabled={busy} onClick={() => setSelected(undefined)}>Cancel</button>
            <button className="button primary" disabled={!reason.trim() || busy || changed || !canChange}>
              {busy ? 'Saving…' : selected.held ? 'Resume new starts' : 'Pause new starts'}
            </button>
          </div>
        </form>
      </Modal>}
    </div>
  );
}
