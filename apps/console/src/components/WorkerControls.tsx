import { useState, type FormEvent } from 'react';
import type { Action, StepOutlook, WorkerCommand, WorkerRequest } from '@trimtab/core';
import { isExternalRunActive } from '@trimtab/core/domain';
import { api } from '../api.ts';
import { Time } from './values.tsx';
import { Modal } from './ui/Modal.tsx';
import { useToast } from './ui/Toast.tsx';

export function CommandStatus({ command }: { command: WorkerCommand }) {
  const label = command.kind === 'stop' ? 'Stop' : 'Lock repair';
  const pending = command.state === 'requested' || command.state === 'acknowledged';
  return (
    <p className="small">
      <strong>{label} {command.state}</strong>
      {command.kind === 'release_lock' && <> · {command.label} · version {command.version}</>}
      {' · '}<Time iso={command.changedAt} />
      {pending && <> · Outcome unknown. {command.state === 'requested'
        ? 'Waiting for the worker to respond.' : 'Waiting for confirmation.'}</>}
      {command.state === 'declined' && ' · Check the source before retrying.'}
    </p>
  );
}

export function WorkerControls({ caseId, outlook, actions, held, holdVersion, canChange, onSaved, repair = false }: {
  caseId: string;
  outlook: StepOutlook;
  actions: Action[];
  held: boolean;
  holdVersion: number;
  canChange: boolean;
  onSaved: () => void;
  repair?: boolean;
}) {
  const { control, runId, status, step, revision } = outlook;
  const toast = useToast();
  const [selected, setSelected] = useState<WorkerRequest>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = actions.find(action => action.target.runId === runId &&
    action.type === (repair ? 'worker.release_lock' : 'worker.stop') &&
    ['queued', 'approved', 'executing'].includes(action.status));
  const command = repair ? control?.release : control?.stop;
  const waiting = command?.state === 'requested' || command?.state === 'acknowledged';
  const label = control?.lockLabel;
  const snapshot = control?.observation;
  const lock = label && snapshot?.labels.includes(label);
  const released = command?.kind === 'release_lock' && command.state === 'confirmed' && command.version === snapshot?.version;
  const allowed = canChange && !pending && !waiting && (repair
    ? held && lock && !released && !outlook.unresolved && (status === 'failed' || status === 'cancelled')
    : control?.canStop && isExternalRunActive(status));
  const stale = !allowed || (selected?.kind === 'release_lock' &&
    (selected.version !== snapshot?.version || selected.holdVersion !== holdVersion));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!selected || stale || busy) return;
    setBusy(true);
    try {
      const result = await api.requestWorkerCommand(caseId, runId, selected);
      if (result.status === 'rejected') toast.error(result.riskReason ?? 'The policy rejected the command.');
      else toast.success(result.status === 'queued' ? 'Command queued for approval.' : 'Command submitted. Check for worker confirmation.');
      setSelected(undefined);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Check the attempt before trying again.');
      onSaved();
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {repair && command && <CommandStatus command={command} />}
      {pending && !waiting && <span className="small">{repair ? 'Lock repair' : 'Stop'} · {pending.status === 'queued'
        ? pending.decisionHold?.reason ?? 'Waiting for approval' : 'Waiting for delivery'}</span>}
      {repair && lock && !waiting && !released && !pending && !allowed && <p>
        {!held ? 'Pause new starts before reviewing this lock.' : isExternalRunActive(status) ? 'Verify the worker stopped first.'
          : outlook.unresolved ? 'Reconcile linked actions first.' : 'Check the lock at the source.'}
      </p>}
      {allowed && <button type="button" className="button small" onClick={() => {
        setError('');
        setSelected(repair && snapshot ? { kind: 'release_lock', version: snapshot.version, holdVersion, reason: '' }
          : { kind: 'stop', reason: '' });
      }}>{repair ? 'Review lock repair' : 'Request stop'}</button>}
      {selected && <Modal open onClose={() => !busy && setSelected(undefined)}
        title={repair ? 'Release this source lock?' : 'Stop this attempt?'}>
        <form className="stack" onSubmit={submit}>
          <strong>{step} · Request {revision}</strong>
          {selected.kind === 'release_lock'
            ? <p>Release only <strong>{label}</strong> at source version {selected.version}. Verify the previous worker stopped
              and reconcile all writes first. The hold stays in place.</p>
            : <p>The worker can stop at its next safe checkpoint. Current work may take time to finish and pending actions
              can still execute. This request leaves the setting for future starts unchanged.</p>}
          <p>Trimtab checks policy before delivery. Only the worker can confirm the outcome.</p>
          <label className="field">{repair ? 'Worker and destination checks' : 'Reason for stopping'}
            <textarea required minLength={repair ? 12 : 1} maxLength={500} value={selected.reason}
              onChange={event => setSelected({ ...selected, reason: event.target.value })} />
          </label>
          {stale ? <p role="alert">This attempt or lock changed. Close the dialog and check the latest evidence.</p>
            : error && <p className="error-note" role="alert">{error}</p>}
          <div className="row">
            <button type="button" className="button" disabled={busy} onClick={() => setSelected(undefined)}>Cancel</button>
            <button className="button primary" disabled={busy || stale || !selected.reason.trim()}>
              {busy ? 'Sending…' : repair ? 'Request repair' : 'Request stop'}
            </button>
          </div>
        </form>
      </Modal>}
    </>
  );
}
