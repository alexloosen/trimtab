import type { AgentRun, PullRequest, RunOutputChunk, RunStatus } from '@trimtab/core';
import { githubBranchUrl, githubCommitUrl, githubRepoUrl, isRunActive } from '@trimtab/core/domain';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type RunnerInfo } from '../api.ts';
import { useRefresh } from '../lib/refresh.ts';
import { useOnline, useResource } from '../lib/resource.ts';
import { runningStep } from '../lib/case-progress.ts';
import { StepIcon } from './CaseSignals.tsx';
import { WorksWith } from './AgentAssignments.tsx';
import { ConfirmDialog } from './ui/Modal.tsx';
import { useToast } from './ui/Toast.tsx';
import { ActorName, Time } from './values.tsx';

const STATUS_CLASSES: Record<RunStatus, string> = {
  queued: 'status-queued',
  running: 'status-executing',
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

function RunLiveStream({ run }: { run: AgentRun }) {
  const active = run.status === 'running' && run.runnerState !== 'unconfirmed';
  const [chunks, setChunks] = useState<RunOutputChunk[]>([]);
  const [streaming, setStreaming] = useState(active);
  const [expanded, setExpanded] = useState(false);
  const preRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    if (!expanded) return;
    const controller = new AbortController();
    void api.streamRunOutput(
      run.id,
      {
        onChunk: (chunk) => {
          setChunks((prev) => (prev.some((c) => c.seq === chunk.seq) ? prev : [...prev, chunk]));
        },
        onDone: () => setStreaming(false),
        onError: () => setStreaming(false),
      },
      controller.signal,
    );
    return () => controller.abort();
  }, [run.id, expanded]);

  useEffect(() => {
    if (preRef.current) preRef.current.scrollTop = preRef.current.scrollHeight;
  }, [chunks.length]);

  if (!expanded) {
    return (
      <div className="row" style={{ marginTop: 4 }}>
        <button type="button" className="link-button small" onClick={() => setExpanded(true)}>
          {active ? 'Show live output buffer' : 'Show recorded output'}
        </button>
      </div>
    );
  }

  return (
    <div className="run-stream">
      <div className="run-stream-head">
        <span className={streaming && active ? 'run-stream-dot live' : 'run-stream-dot'} aria-hidden="true" />
        <span className="small">
          <strong>{active ? 'Live agent activity' : 'Run output buffer'}</strong>
          {chunks.length > 0 && <span className="muted"> · {chunks.length} {chunks.length === 1 ? 'chunk' : 'chunks'}</span>}
        </span>
        <span className="spacer" />
        <button type="button" className="link-button small" onClick={() => setExpanded(false)}>
          Hide
        </button>
      </div>
      <pre ref={preRef} className="run-stream-log">
        {chunks.length === 0 ? (
          <span className="muted">{active ? 'Waiting for output from the agent process…' : 'No buffered live output (buffers are kept in memory for 5 minutes after a run finishes).'}</span>
        ) : (
          chunks.map((chunk) => (
            <span key={chunk.seq} className={`run-chunk-${chunk.stream}`}>
              {chunk.text}
            </span>
          ))
        )}
      </pre>
    </div>
  );
}

const RESULT_PREVIEW_CHARS = 280;
const RESULT_PREVIEW_LINES = 4;

function CollapsibleRunResult({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const lines = text.split('\n');
  const isLong = text.length > RESULT_PREVIEW_CHARS || lines.length > RESULT_PREVIEW_LINES;
  if (!isLong) return <p className="mail-body">{text}</p>;
  const preview =
    lines.length > RESULT_PREVIEW_LINES
      ? `${lines.slice(0, RESULT_PREVIEW_LINES).join('\n').slice(0, RESULT_PREVIEW_CHARS).trimEnd()}…`
      : `${text.slice(0, RESULT_PREVIEW_CHARS).trimEnd()}…`;
  return (
    <div className="stack-xs">
      <p className="mail-body">{expanded ? text : preview}</p>
      <div>
        <button type="button" className="link-button small" onClick={() => setExpanded((open) => !open)}>
          {expanded ? 'Show less' : 'Show full output'}
        </button>
      </div>
    </div>
  );
}

function RunCard({ run, mayDecide, defaultCollapsed = false, stale }: {
  run: AgentRun; mayDecide: boolean; defaultCollapsed?: boolean; stale: boolean;
}) {
  const online = useOnline();
  const { bump } = useRefresh();
  const toast = useToast();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(defaultCollapsed && !isRunActive(run.status));
  const took = duration(run);
  const unconfirmed = run.runnerState === 'unconfirmed';
  const cancelLabel = unconfirmed ? 'Record cancellation' : 'Stop run';

  async function cancel() {
    setBusy(true);
    try {
      await api.cancelRun(run.id);
      setConfirmOpen(false);
      bump();
      toast.info(unconfirmed ? 'Cancellation recorded. Check the worker before retrying.' : `Cancelled ${run.agentId} run.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setConfirmOpen(false);
    } finally {
      setBusy(false);
    }
  }

  const liveStep = runningStep(run, stale || !online);

  return (
    <article className={liveStep ? 'card message run-card-live' : 'card message'}>
      {liveStep && <div className="activity-live-bar" aria-hidden="true" />}
      <header className="message-head">
        {run.runnerState === 'unconfirmed' ? <span className="badge status-queued">Run unconfirmed</span>
          : <span className={`badge status ${STATUS_CLASSES[run.status]}`}>
            <StepIcon step={liveStep} />{run.runnerState === 'stopping' ? 'Stopping' : run.status.replace('_', ' ')}
          </span>}
        <strong>{run.agentId}</strong>
        {run.runtime && (
          <span className="muted small">
            <WorksWith runtime={run.runtime} model={run.model} />
          </span>
        )}
        {run.sandboxMode === 'container' && (
          <span className="badge" title="Executed inside an isolated Docker container sandbox">
            container sandbox
          </span>
        )}
        {run.contextVersions && run.contextVersions.length > 0 && (
          <span
            className="badge"
            title={run.contextVersions.map((c) => `${c.name}@v${c.version}-${c.sha256.slice(0, 8)}`).join(', ')}
          >
            context: {run.contextVersions.map((c) => `${c.name}@v${c.version}`).join(', ')}
          </span>
        )}
        {run.trigger && (
          <span className="muted small">
            rule <code>{run.trigger.rule}</code>
          </span>
        )}
        {run.workspace?.pull ? (
          <a className="small" href={githubCommitUrl(run.workspace.repo, run.workspace.pull.headSha)} target="_blank" rel="noreferrer">
            {run.workspace.repo} #{run.workspace.pull.pr} · <code>{run.workspace.pull.headSha.slice(0, 8)}</code>
          </a>
        ) : run.workspace && (
          <span className="muted small">
            <a href={githubBranchUrl(run.workspace.repo, run.workspace.branch)} target="_blank" rel="noreferrer">
              <code>{run.workspace.branch}</code>
            </a>{' '}
            of{' '}
            <a href={githubRepoUrl(run.workspace.repo)} target="_blank" rel="noreferrer">
              {run.workspace.repo}
            </a>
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
        {!isRunActive(run.status) && (
          <button type="button" className="link-button small" onClick={() => setCollapsed((prev) => !prev)}>
            {collapsed ? 'Expand' : 'Collapse'}
          </button>
        )}
      </header>
      {collapsed ? (
        <p className="muted small" style={{ margin: '4px 0 0' }}>
          {run.error
            ? `Error: ${run.error.slice(0, 140)}${run.error.length > 140 ? '…' : ''}`
            : run.result
              ? `${run.result.split('\n')[0]?.slice(0, 140)}${run.result.length > 140 ? '…' : ''}`
              : 'No output recorded.'}
        </p>
      ) : (
        <>
          <details>
            <summary className="small">Task</summary>
            <p className="mail-body">{run.task}</p>
          </details>
          {run.result && <CollapsibleRunResult text={run.result} />}
          {run.error && <p className="error-note">{run.error}</p>}
          <RunLiveStream run={run} />
        </>
      )}
      {error && (
        <p className="error-note" role="alert">
          {error}
        </p>
      )}
      {mayDecide && isRunActive(run.status) && run.runnerState !== 'stopping' && (
        <div className="row">
          <span className="small">{unconfirmed ? 'Check the worker first. No active controller was found.'
            : 'Stops only this managed run. External workflows continue.'}</span>
          <button type="button" className="button small danger" onClick={() => setConfirmOpen(true)}>
            {cancelLabel}
          </button>
        </div>
      )}
      <ConfirmDialog
        open={confirmOpen}
        title={unconfirmed ? `Record cancellation of ${run.agentId}?` : `Stop ${run.agentId} run?`}
        message={unconfirmed ? 'Trimtab marks this run as cancelled but cannot confirm that the process has stopped. Check the worker before starting another run.'
          : 'Trimtab cancels this managed run. Uncommitted work may be lost. External workflows and actions already proposed are unaffected.'}
        confirmLabel={cancelLabel}
        danger
        busy={busy}
        onConfirm={() => void cancel()}
        onCancel={() => setConfirmOpen(false)}
      />
    </article>
  );
}

function StartRunForm({ caseId, runner, pulls, onStarted }: {
  caseId: string; runner: RunnerInfo; pulls?: PullRequest[]; onStarted: () => void;
}) {
  const [agentId, setAgentId] = useState(runner.roles[0]?.id ?? '');
  const [repo, setRepo] = useState(runner.repos[0] ?? '');
  const [selection, setSelection] = useState('');
  const [task, setTask] = useState('');
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const role = runner.roles.find((r) => r.id === agentId);
  const policy = useResource('run-policy', api.policy);
  const agents = useResource('run-agents', api.agents);
  const paused = agents.data?.some(agent => agent.id === agentId && agent.status !== 'active');
  const grants = policy.data?.agents;
  const runtimeReady = runner.runtimes.some(runtime => runtime.id === role?.assignment.runtime && runtime.available);
  const isolatedWorkspace = runner.isolated && role?.workspace;
  const open = isolatedWorkspace ? pulls?.filter(p => p.repo === repo && p.state === 'open') ?? [] : [];
  const revision = (p: PullRequest) => p.id + '/' + p.headSha;
  const selected = selection ? open.find(p => revision(p) === selection) : open.length === 1 ? open[0] : undefined;
  const missingRevision = isolatedWorkspace && (!pulls || ((selection || open.length > 0) && !selected?.headSha));
  const blocker = paused ? 'This agent is paused.' : !runtimeReady ? 'The assigned runtime is unavailable.'
    : role?.workspace && !repo ? 'This role needs a configured repository.' : null;
  const needsRepoPicker = Boolean(role?.workspace && runner.repos.length > 1);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (missingRevision) return;
    setState({ busy: true, error: null });
    try {
      await api.startRun(caseId, {
        agentId, task: task.trim(), ...((needsRepoPicker || isolatedWorkspace) && repo ? { repo } : {}),
        ...(selected?.headSha ? { pr: selected.number, headSha: selected.headSha } : {}),
      });
      setTask('');
      setSelection('');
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
            <select value={repo} onChange={(e) => { setRepo(e.target.value); setSelection(''); }} disabled={state.busy}>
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
      {isolatedWorkspace && open.length > 0 && (
        <label className="field">
          <span>Pull request revision</span>
          <select aria-label="Pull request revision" value={selected ? revision(selected) : ''} disabled={state.busy}
            onChange={event => setSelection(event.target.value)} required>
            <option value="" disabled>Choose an open PR</option>
            {open.map(p => <option key={p.id} value={revision(p)} disabled={!p.headSha}>
              #{p.number} · {p.headSha?.slice(0, 8) ?? 'Revision unknown'}
            </option>)}
          </select>
        </label>
      )}
      {isolatedWorkspace && !pulls && <p role="status">Waiting for the current PR list.</p>}
      {isolatedWorkspace && selection && !selected && (
        <p role="alert">The selected revision changed or closed. <button className="button small" type="button"
          onClick={() => setSelection('')}>Reset selection</button></p>
      )}
      {role?.workspace && repo && <p className="hint">Workspace · {repo}
        {isolatedWorkspace ? (open.length ? ' · Isolated PR checkout' : ' · Isolated default branch checkout') : ' on the case branch'}</p>}
      {blocker && <p role="status">{blocker} <a href={`#/agents/${encodeURIComponent(agentId)}`}>Review agent setup</a></p>}
      {policy.error || agents.error ? <p role="alert">Could not verify the current agent or policy. Refresh before starting work.</p>
        : grants && !grants[agentId]?.may?.length
          ? <p className="callout warn">No action permissions. This agent can only advise. <a href={`#/agents/${encodeURIComponent(agentId)}/access`}>Review access</a></p>
          : <a className="small" href={`#/policy/check?agent=${encodeURIComponent(agentId)}`}>Check permission for a target</a>}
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
        <button type="submit" className="button primary" disabled={state.busy || !agentId || !!blocker || !!missingRevision || !policy.data || !agents.data || !!agents.error || !!policy.error}>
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
  pulls,
  runs,
  runner,
  mayDecide,
  warning,
  historical,
  stale = false,
}: {
  caseId: string;
  pulls?: PullRequest[];
  runs: AgentRun[];
  runner: RunnerInfo | undefined;
  mayDecide: boolean;
  warning?: string;
  historical: boolean;
  stale?: boolean;
}) {
  const { bump } = useRefresh();
  const latest = runs.find(run => isRunActive(run.status)) ?? runs[0];
  const busy = latest && isRunActive(latest.status);
  const result = runs.find(run => run.status === 'succeeded' && run.result?.trim());
  return (
    <div className="stack">
      {latest && (
        <div className="card">
          <strong>{latest.agentId} · {latest.status.replace('_', ' ')}</strong>
          <p>{busy ? 'Follow the active run below.' : historical ? 'Earlier managed work on this case.' : latest.status === 'succeeded'
            ? 'Review the result and check for pending decisions.'
            : 'Check the stopped run and any pending actions. Start run opens a new session for the selected role on this case.'}</p>
          {result?.result && <p>Last useful result from {result.agentId} · {result.result.slice(0, 240)}</p>}
        </div>
      )}
      {mayDecide && runner?.enabled && !busy && <>
        {warning && <p className="callout warn">{warning}</p>}
        <StartRunForm caseId={caseId} runner={runner} pulls={pulls} onStarted={bump} />
      </>}
      {mayDecide && runner && !runner.enabled && runs.length === 0 && (
        <p className="muted small">
          Agent runs are not enabled yet. Configure an AI runtime under <a href="#/settings/runtimes">Settings → AI Runtimes</a>.
        </p>
      )}
      {runs.map((run, index) => (
        <RunCard
          key={run.id}
          run={run}
          stale={stale}
          mayDecide={mayDecide}
          defaultCollapsed={index > 0}
        />
      ))}
    </div>
  );
}
