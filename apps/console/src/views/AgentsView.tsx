import type { Agent } from '@trimtab/core';
import { AGENT_RUNTIMES, RUNTIME_NAMES, type AgentRuntime } from '@trimtab/core/domain';
import { useState, type FormEvent } from 'react';
import { api, type RunnerInfo } from '../api.ts';
import { AgentAssignments, AssignmentForm, WorksWith } from '../components/AgentAssignments.tsx';
import { ModelField } from '../components/ModelField.tsx';
import { AgentStatusBadge } from '../components/badges.tsx';
import { Empty, ErrorNote, PageHeader } from '../components/page.tsx';
import { SecretNotice } from '../components/SecretNotice.tsx';
import { Time } from '../components/values.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { can, useSession } from '../lib/session.ts';

interface Secret {
  title: string;
  value: string;
}

function RegisterAgentForm({ onRegistered }: { onRegistered: (secret: Secret) => void }) {
  const [id, setId] = useState('');
  const [description, setDescription] = useState('');
  const [runtime, setRuntime] = useState<AgentRuntime | ''>('');
  const [model, setModel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { agent, token } = await api.registerAgent(id.trim(), description.trim(), runtime ? { runtime, model: model.trim() || null } : null);
      setId('');
      setDescription('');
      setRuntime('');
      setModel('');
      onRegistered({ title: `Token for agent ${agent.id}`, value: token });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card form-card" onSubmit={submit}>
      <div className="form-grid">
        <label className="field">
          <span>Agent id</span>
          <input value={id} onChange={(e) => setId(e.target.value)} placeholder="clarifier" pattern="[a-z0-9][a-z0-9._\-]*" required disabled={busy} />
        </label>
        <label className="field wide-field">
          <span>What it does</span>
          <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Asks customers follow-up questions" disabled={busy} />
        </label>
        <label className="field">
          <span>Runs on</span>
          <select
            value={runtime}
            onChange={(e) => {
              setRuntime(e.target.value as AgentRuntime | '');
              setModel('');
            }}
            disabled={busy}
          >
            <option value="">Not recorded</option>
            {AGENT_RUNTIMES.map((candidate) => (
              <option key={candidate} value={candidate}>
                {RUNTIME_NAMES[candidate]}
              </option>
            ))}
          </select>
        </label>
        {runtime && <ModelField key={runtime} runtime={runtime} value={model} onChange={setModel} disabled={busy} />}
      </div>
      <p className="muted small">
        If Trimtab starts it (a role of the same id), this is what it runs on; an agent that connects with its own token is not changed by it, but
        everyone sees what it runs on. Admins can change it later.
      </p>
      {error && (
        <p className="error-note" role="alert">
          {error}
        </p>
      )}
      <div className="row">
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? 'Registering…' : 'Register agent'}
        </button>
        <span className="muted small">Its token is shown once; configure the agent with it.</span>
      </div>
    </form>
  );
}

function AgentActions({ agent, onSecret, onError }: { agent: Agent; onSecret: (s: Secret) => void; onError: (e: string) => void }) {
  const { bump } = useRefresh();
  const { user } = useSession();
  const [busy, setBusy] = useState(false);

  async function run(task: () => Promise<unknown>) {
    setBusy(true);
    try {
      await task();
      bump();
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="row">
      <button
        type="button"
        className="button small"
        disabled={busy}
        onClick={() => {
          if (agent.status !== 'active') return void run(() => api.resumeAgent(agent.id));
          const reason = window.prompt(`Pause ${agent.id}: its tokens are refused, its runs stop and its approved actions wait. Why?`)?.trim();
          if (reason) void run(() => api.pauseAgent(agent.id, reason));
        }}
      >
        {agent.status === 'active' ? 'Pause' : 'Resume'}
      </button>
      {can(user, 'admin') && (
        <button
          type="button"
          className="button small"
          disabled={busy}
          onClick={() =>
            window.confirm(`Issue a new token for ${agent.id}? The current one stops working at once.`) &&
            run(async () => {
              const { token } = await api.rotateAgentToken(agent.id);
              onSecret({ title: `New token for agent ${agent.id}`, value: token });
            })
          }
        >
          {agent.hasToken ? 'Rotate token' : 'Issue token'}
        </button>
      )}
    </div>
  );
}

/**
 * What an agent runs on. Roles are changed under "Who works on what"; an agent that connects with
 * its own token is changed here, by admins.
 */
function WorksWithCell({ agentId, runner, mayAssign }: { agentId: string; runner: RunnerInfo | null; mayAssign: boolean }) {
  const [editing, setEditing] = useState(false);
  if (!runner) return <span className="muted">…</span>;
  const current = runner.worksWith.find((entry) => entry.agentId === agentId);
  if (editing) {
    const startingPoint = current ?? { runtime: 'claude-code' as const, model: null, pricing: null, assigned: null };
    return <AssignmentForm agentId={agentId} current={startingPoint} runner={runner} startedByTrimtab={false} onDone={() => setEditing(false)} />;
  }
  return (
    <>
      {current ? <WorksWith runtime={current.runtime} model={current.model} /> : <span className="muted">not recorded</span>}
      {current?.role && <p className="muted small">a role Trimtab starts</p>}
      {mayAssign && !current?.role && (
        <p>
          <button type="button" className="link-button small" onClick={() => setEditing(true)}>
            {current ? 'Change' : 'Record'}
          </button>
        </p>
      )}
    </>
  );
}

/** Registered agents; approvers pause and resume them; admins register them and rotate their tokens. */
export function AgentsView() {
  const { user } = useSession();
  const isAdmin = can(user, 'admin');
  const mayPause = can(user, 'approver');
  const { version, bump } = useRefresh();
  const agents = useResource(`agents:${version}`, api.agents, 10000);
  const runner = useResource(`runner:${version}`, api.runner);
  const [secret, setSecret] = useState<Secret | null>(null);
  const [error, setError] = useState<string | null>(null);

  return (
    <>
      <PageHeader title="Agents">
        <span className="muted">
          Every agent proposes actions with its own token. A paused agent's tokens are refused, its runs stop and its approved actions wait.
        </span>
      </PageHeader>
      {secret && <SecretNotice title={secret.title} secret={secret.value} onDone={() => setSecret(null)} />}
      {agents.error && <ErrorNote error={agents.error} />}
      {error && (
        <p className="error-note" role="alert">
          {error}
        </p>
      )}
      {agents.data?.length === 0 && <Empty title="No agents registered.">{isAdmin ? 'Register the first one below.' : 'An admin registers them.'}</Empty>}
      {agents.data && agents.data.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Agent</th>
                <th>Description</th>
                <th>Works with</th>
                <th>Status</th>
                <th>Token</th>
                <th>Registered</th>
                {mayPause && <th />}
              </tr>
            </thead>
            <tbody>
              {agents.data.map((agent) => (
                <tr key={agent.id}>
                  <td>
                    <a href={`#/agents/${agent.id}`}>
                      <code>{agent.id}</code>
                    </a>
                  </td>
                  <td className="wide">{agent.description || <span className="muted">—</span>}</td>
                  <td className="works-with">
                    <WorksWithCell agentId={agent.id} runner={runner.data ?? null} mayAssign={isAdmin} />
                  </td>
                  <td>
                    <AgentStatusBadge status={agent.status} />
                    {agent.pausedReason && <p className="muted small">{agent.pausedReason}</p>}
                  </td>
                  <td className="muted nowrap">
                    {agent.hasToken && agent.tokenCreatedAt ? (
                      <>
                        issued <Time iso={agent.tokenCreatedAt} />
                      </>
                    ) : (
                      'none'
                    )}
                  </td>
                  <td className="muted nowrap">
                    <Time iso={agent.createdAt} />
                  </td>
                  {mayPause && (
                    <td className="nowrap">
                      <AgentActions agent={agent} onSecret={setSecret} onError={setError} />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {runner.data && runner.data.roles.length > 0 && (
        <section className="section">
          <h2>Who works on what</h2>
          <p className="muted small">
            Each role is a task of the pipeline. Trimtab starts it with the runtime and model chosen here: Claude Code, OpenAI's Codex CLI or
            Google's Gemini CLI. Whatever runs it, it acts only through Trimtab, under the same policy.
            {isAdmin ? ' Changes are recorded in the audit log and apply to the next run.' : ' Admins change this.'}
          </p>
          <AgentAssignments runner={runner.data ?? null} mayAssign={isAdmin} />
        </section>
      )}
      {isAdmin && (
        <section className="section">
          <h2>Register an agent</h2>
          <RegisterAgentForm
            onRegistered={(registered) => {
              setSecret(registered);
              bump();
            }}
          />
        </section>
      )}
    </>
  );
}
