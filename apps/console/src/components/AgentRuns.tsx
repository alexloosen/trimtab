import type { AgentRun, RunStatus } from '@trimtab/core';
import { isRunActive } from '@trimtab/core/domain';
import { useState, type FormEvent } from 'react';
import { api, type RunnerInfo } from '../api.ts';
import { useRefresh } from '../lib/refresh.ts';
import { WorksWith } from './AgentAssignments.tsx';
import { ConfirmDialog } from './ui/Modal.tsx';
import { useToast } from './ui/Toast.tsx';
import { ActorName, Time } from './values.tsx';

const STATUS_CLASSES: Record<RunStatus, string> = {
  queued: 'status-queued',
  running: 'status-queued',
  succeeded: 'status-executed',
  failed: 'status-failed',
  timed_out: 'status-failed',
  cancelled: 'status-rejected',
  interrupted: 'status-failed',
};

function duration(run: AgentRun): string | null {
  if (!run.startedAt || !run.finishedAt) return null;
  const seconds = Math.round((Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000);
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

function RunCard({ run, mayDecide }: { run: AgentRun; mayDecide: boolean }) {
  const { bump } = useRefresh();
  const toast = useToast();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const took = duration(run);

  async function cancel() {
    setBusy(true);
    try {
      await api.cancelRun(run.id);
      setConfirmOpen(false);
      bump();
      toast.info(`Stopped ${run.agentId} run.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setConfirmOpen(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="card message">
      <header className="message-head">
        <span className={`badge status ${STATUS_CLASSES[run.status]}`}>{run.status.replace('_', ' ')}</span>
        <strong>{run.agentId}</strong>
        {run.runtime && (
          <span className="muted small">
            <WorksWith runtime={run.runtime} model={run.model} />
          </span>
        )}
        {run.trigger && (
          <span className="muted small">
            rule <code>{run.trigger.rule}</code>
          </span>
        )}
        {run.workspace && (
          <span className="muted small">
            <code>{run.workspace.branch}</code> of {run.workspace.repo}
          </span>
        )}
        <span className="spacer" />
        <span className="muted small">
          started by <ActorName actor={run.startedBy} /> <Time iso={run.createdAt} />
          {took && ` · ${took}`}
          {run.turns !== null && ` · ${run.turns} turns`}
          {run.costUsd !== null && ` · ${run.costUsd.toFixed(2)} USD`}
          {run.costUsd === null && run.inputTokens !== null && ` · ${(run.inputTokens + (run.outputTokens ?? 0)).toLocaleString('en')} tokens`}
        </span>
      </header>
      <details>
        <summary className="small">Task</summary>
        <p className="mail-body">{run.task}</p>
      </details>
      {run.result && <p className="mail-body">{run.result}</p>}
      {run.error && <p className="error-note">{run.error}</p>}
      {error && (
        <p className="error-note" role="alert">
          {error}
        </p>
      )}
      {mayDecide && isRunActive(run.status) && (
        <div className="row">
          <button type="button" className="button small danger" onClick={() => setConfirmOpen(true)}>
            Stop run
          </button>
        </div>
      )}
      <ConfirmDialog
        open={confirmOpen}
        title={`Stop ${run.agentId} run?`}
        message="The agent process will be terminated immediately and any uncommitted work in its worktree will be lost."
        confirmLabel="Stop run"
        danger
        busy={busy}
        onConfirm={() => void cancel()}
        onCancel={() => setConfirmOpen(false)}
      />
    </article>
  );
}

function StartRunForm({ caseId, runner, onStarted }: { caseId: string; runner: RunnerInfo; onStarted: () => void }) {
  const [agentId, setAgentId] = useState(runner.roles[0]?.id ?? '');
  const [repo, setRepo] = useState(runner.repos[0] ?? '');
  const [task, setTask] = useState('');
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const role = runner.roles.find((r) => r.id === agentId);
  const needsRepoPicker = Boolean(role?.workspace && runner.repos.length > 1);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setState({ busy: true, error: null });
    try {
      await api.startRun(caseId, { agentId, task: task.trim(), ...(needsRepoPicker && repo ? { repo } : {}) });
      setTask('');
      setState({ busy: false, error: null });
      onStarted();
    } catch (e) {
      setState({ busy: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  return (
    <form className="card form-card" onSubmit={submit}>
      <div className="form-grid">
        <label className="field">
          <span>Agent role</span>
          <select value={agentId} onChange={(e) => setAgentId(e.target.value)} disabled={state.busy}>
            {runner.roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.id}: {r.description}
              </option>
            ))}
          </select>
        </label>
        {needsRepoPicker && (
          <label className="field">
            <span>Repository</span>
            <select value={repo} onChange={(e) => setRepo(e.target.value)} disabled={state.busy}>
              {runner.repos.map((candidate) => (
                <option key={candidate} value={candidate}>
                  {candidate}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {role && (
        <p className="muted small">
          Works with <WorksWith runtime={role.assignment.runtime} model={role.assignment.model} />
        </p>
      )}
      {role?.workspace && <p className="hint">This role writes code in its own git worktree on the case's branch.</p>}
      <label className="field">
        <span>Task</span>
        <textarea
          rows={3}
          value={task}
          onChange={(e) => setTask(e.target.value)}
          placeholder="What should the agent do on this case?"
          required
          disabled={state.busy}
        />
      </label>
      {state.error && (
        <p className="error-note" role="alert">
          {state.error}
        </p>
      )}
      <div className="row">
        <button type="submit" className="button primary" disabled={state.busy || !agentId}>
          {state.busy ? 'Starting…' : 'Start run'}
        </button>
        <span className="muted small">Every external effect goes through the active policy.</span>
      </div>
    </form>
  );
}

/** The agents Trimtab started on a case (ADR 0010), newest first, and, for approvers, a form to start one. */
export function AgentRuns({
  caseId,
  runs,
  runner,
  mayDecide,
}: {
  caseId: string;
  runs: AgentRun[];
  runner: RunnerInfo | undefined;
  mayDecide: boolean;
}) {
  const { bump } = useRefresh();
  const busy = runs.some((run) => isRunActive(run.status));
  return (
    <div className="stack">
      {mayDecide && runner?.enabled && !busy && <StartRunForm caseId={caseId} runner={runner} onStarted={bump} />}
      {mayDecide && runner && !runner.enabled && runs.length === 0 && (
        <p className="muted small">
          Agent runs are not enabled yet. Configure an AI runtime under <a href="#/settings/runtimes">Settings → AI Runtimes</a>.
        </p>
      )}
      {runs.map((run) => (
        <RunCard key={run.id} run={run} mayDecide={mayDecide} />
      ))}
    </div>
  );
}
