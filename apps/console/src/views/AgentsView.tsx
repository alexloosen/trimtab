import type { Agent, AgentRuntime } from '@trimtab/core';
import { AGENT_RUNTIMES, RUNTIME_NAMES } from '@trimtab/core/domain';
import { useState, type FormEvent } from 'react';
import { api, type RunnerInfo } from '../api.ts';
import { WorksWith } from '../components/AgentAssignments.tsx';
import { LiveCases } from '../components/CaseActivity.tsx';
import { ModelField } from '../components/ModelField.tsx';
import { SecretNotice } from '../components/SecretNotice.tsx';
import { AgentStatusBadge } from '../components/badges.tsx';
import { Empty, ErrorNote, PageHeader } from '../components/page.tsx';
import { Drawer } from '../components/ui/Drawer.tsx';
import { PlusIcon, SearchIcon } from '../components/ui/Icons.tsx';
import { ConfirmDialog, Modal, PromptDialog } from '../components/ui/Modal.tsx';
import { StatusPill, Switch, Tabs } from '../components/ui/Primitives.tsx';
import { useToast } from '../components/ui/Toast.tsx';
import { Time } from '../components/values.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { can, useSession } from '../lib/session.ts';

const STANDARD_TOOLS = ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash'] as const;

interface SecretBanner {
  title: string;
  value: string;
  mcpUrl?: string;
}

function AddAgentDrawer({
  open,
  onClose,
  onRoleCreated,
  onExternalRegistered,
}: {
  open: boolean;
  onClose: () => void;
  onRoleCreated: (id: string) => void;
  onExternalRegistered: (secret: SecretBanner) => void;
}) {
  const [kind, setKind] = useState<'role' | 'external'>('role');
  const [id, setId] = useState('');
  const [description, setDescription] = useState('');
  const [runtime, setRuntime] = useState<AgentRuntime>('claude-code');
  const [externalRuntime, setExternalRuntime] = useState<AgentRuntime | ''>('');
  const [model, setModel] = useState('');
  const [tools, setTools] = useState<string[]>(['Read', 'Glob', 'Grep']);
  const [workspace, setWorkspace] = useState(false);
  const [instructions, setInstructions] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function toggleTool(tool: string) {
    setTools((prev) => (prev.includes(tool) ? prev.filter((t) => t !== tool) : [...prev, tool]));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const cleanedId = id.trim();
    try {
      if (kind === 'role') {
        await api.upsertRoleConfig(cleanedId, {
          description: description.trim(),
          runtime,
          model: model.trim() || null,
          tools,
          allow: [],
          workspace,
          instructions: instructions.trim(),
        });
        onRoleCreated(cleanedId);
        onClose();
      } else {
        const { agent, token } = await api.registerAgent(
          cleanedId,
          description.trim(),
          externalRuntime ? { runtime: externalRuntime, model: model.trim() || null } : null,
        );
        onExternalRegistered({
          title: `Token for external agent ${agent.id}`,
          value: token,
          mcpUrl: `${window.location.origin}/mcp`,
        });
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Add agent"
      subtitle="Create a managed role that Trimtab launches, or register an external MCP/REST agent."
      footer={
        <>
          <button type="button" className="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="add-agent-form" className="button primary" disabled={busy || !id.trim()}>
            {busy ? 'Saving…' : kind === 'role' ? 'Create managed role' : 'Register agent'}
          </button>
        </>
      }
    >
      <form id="add-agent-form" className="stack" onSubmit={submit}>
        <Tabs
          active={kind}
          onChange={(next) => {
            setKind(next);
            setError(null);
          }}
          tabs={[
            { id: 'role', label: 'Managed role' },
            { id: 'external', label: 'External (MCP / REST)' },
          ]}
        />

        <p className="muted small">
          {kind === 'role'
            ? 'Trimtab starts managed roles on demand or from the pipeline using an enabled AI runtime, and registers them automatically.'
            : 'External agents run in your own process or IDE and authenticate to Trimtab with a one-time Bearer token.'}
        </p>

        <div className="field-row">
          <label className="field">
            <span className="field-label">Agent ID</span>
            <input
              value={id}
              onChange={(e) => setId(e.target.value)}
              placeholder={kind === 'role' ? 'reviewer' : 'clarifier'}
              pattern="[a-z0-9][a-z0-9._\-]*"
              className="mono"
              required
              disabled={busy}
            />
            <span className="field-help">Lowercase letters, digits, dots, underscores, or hyphens.</span>
          </label>
          <label className="field">
            <span className="field-label">Description</span>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={kind === 'role' ? 'Reviews pull requests for security issues' : 'Asks customers follow-up questions'}
              required={kind === 'role'}
              disabled={busy}
            />
          </label>
        </div>

        {kind === 'role' ? (
          <>
            <div className="field-row">
              <label className="field">
                <span className="field-label">Default runtime</span>
                <select
                  value={runtime}
                  onChange={(e) => {
                    setRuntime(e.target.value as AgentRuntime);
                    setModel('');
                  }}
                  disabled={busy}
                >
                  {AGENT_RUNTIMES.map((candidate) => (
                    <option key={candidate} value={candidate}>
                      {RUNTIME_NAMES[candidate]}
                    </option>
                  ))}
                </select>
              </label>
              <ModelField key={runtime} runtime={runtime} value={model} onChange={setModel} disabled={busy} />
            </div>

            <div className="stack-sm">
              <span className="field-label">Allowed local tools</span>
              <p className="hint">These tools run inside the workspace. Review external action permissions separately after saving.</p>
              <div className="tool-grid">
                {STANDARD_TOOLS.map((tool) => (
                  <label key={tool} className="tool-option">
                    <input type="checkbox" checked={tools.includes(tool)} onChange={() => toggleTool(tool)} disabled={busy} />
                    <span>{tool}</span>
                  </label>
                ))}
              </div>
            </div>

            <Switch
              checked={workspace}
              onChange={setWorkspace}
              disabled={busy}
              label="Git workspace"
              description="Clone the configured repository before starting runs for this role."
            />

            <label className="field">
              <span className="field-label">Role instructions (system prompt)</span>
              <textarea
                rows={7}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                placeholder="Explain what this role should inspect, how it should reason, and which Trimtab actions it should propose…"
                required
                disabled={busy}
              />
            </label>
          </>
        ) : (
          <div className="field-row">
            <label className="field">
              <span className="field-label">Runtime (optional, for audit visibility)</span>
              <select
                value={externalRuntime}
                onChange={(e) => {
                  setExternalRuntime(e.target.value as AgentRuntime | '');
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
            {externalRuntime && <ModelField key={externalRuntime} runtime={externalRuntime} value={model} onChange={setModel} disabled={busy} />}
          </div>
        )}

        {error && (
          <p className="error-note" role="alert">
            {error}
          </p>
        )}
      </form>
    </Drawer>
  );
}

type AgentFilter = 'all' | 'managed' | 'external' | 'paused';

function runtimeStatus(runner: RunnerInfo | null, runtime: AgentRuntime): boolean {
  if (!runner) return true;
  return runner.runtimes.find((r) => r.id === runtime)?.available ?? false;
}

function AssignAllModal({
  open,
  runner,
  managedIds,
  allIds,
  onApplied,
  onClose,
}: {
  open: boolean;
  runner: RunnerInfo | null;
  managedIds: string[];
  allIds: string[];
  onApplied: (count: number, runtime: AgentRuntime, model: string | null) => void;
  onClose: () => void;
}) {
  const choices = runner?.runtimes ?? AGENT_RUNTIMES.map((id) => ({ id, name: RUNTIME_NAMES[id], setUp: false, access: null, available: false }));
  const firstAvailable = choices.find((c) => c.available)?.id ?? choices[0]?.id ?? 'claude-code';
  const [runtime, setRuntime] = useState<AgentRuntime>(firstAvailable);
  const [model, setModel] = useState('');
  const managedCount = managedIds.length;
  const allCount = allIds.length;
  const [scope, setScope] = useState<'managed' | 'all'>(managedCount > 0 ? 'managed' : 'all');
  const [inputPrice, setInputPrice] = useState('');
  const [outputPrice, setOutputPrice] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const priced = runtime !== 'claude-code';
  const targetCount = scope === 'managed' ? managedCount : allCount;

  async function submit(event: FormEvent) {
    event.preventDefault();
    let pricing: { inputUsdPerMTok: number; outputUsdPerMTok: number } | null = null;
    if (priced && (inputPrice.trim() !== '' || outputPrice.trim() !== '')) {
      const i = Number(inputPrice);
      const o = Number(outputPrice);
      if (!Number.isFinite(i) || !Number.isFinite(o) || i < 0 || o < 0) {
        setError('Enter both input and output prices in USD per million tokens, or leave both empty.');
        return;
      }
      pricing = { inputUsdPerMTok: i, outputUsdPerMTok: o };
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.assignAllAgents({
        runtime,
        model: model.trim() || null,
        pricing,
        scope,
      });
      onApplied(res.updated.length, res.runtime, res.model);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      title="Set model for all agents"
      subtitle="Choose one primary runtime and model as a baseline; you can still override any individual agent afterwards."
      onClose={busy ? () => undefined : onClose}
      footer={
        <>
          <button type="button" className="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="assign-all-form" className="button primary" disabled={busy || targetCount === 0}>
            {busy ? 'Applying…' : `Apply to ${targetCount} ${targetCount === 1 ? 'agent' : 'agents'}`}
          </button>
        </>
      }
    >
      <form id="assign-all-form" className="stack" onSubmit={submit}>
        <p>Changes the runtime, model and pricing for future runs. The directory filter does not limit this change.</p>
        <p>Affected agents · <strong>{(scope === 'managed' ? managedIds : allIds).join(', ') || 'None'}</strong></p>
        <label className="field">
          <span>Apply to</span>
          <select value={scope} onChange={(e) => setScope(e.target.value as 'managed' | 'all')} disabled={busy}>
            <option value="managed">Managed roles only ({managedCount})</option>
            <option value="all">All agents ({allCount})</option>
          </select>
        </label>

        <label className="field">
          <span>Runtime</span>
          <select
            value={runtime}
            onChange={(e) => {
              setRuntime(e.target.value as AgentRuntime);
              setModel('');
            }}
            disabled={busy}
          >
            {choices.map((candidate) => (
              <option key={candidate.id} value={candidate.id} disabled={scope === 'managed' && !candidate.available}>
                {candidate.name}
                {candidate.available ? '' : candidate.setUp ? ' (no API key)' : ' (not set up)'}
              </option>
            ))}
          </select>
        </label>

        <ModelField key={runtime} runtime={runtime} value={model} onChange={setModel} disabled={busy} />

        {priced && (
          <div className="form-grid-2">
            <label className="field">
              <span>USD / 1M input tokens (optional)</span>
              <input type="number" min="0" step="any" inputMode="decimal" value={inputPrice} onChange={(e) => setInputPrice(e.target.value)} disabled={busy} />
            </label>
            <label className="field">
              <span>USD / 1M output tokens (optional)</span>
              <input type="number" min="0" step="any" inputMode="decimal" value={outputPrice} onChange={(e) => setOutputPrice(e.target.value)} disabled={busy} />
            </label>
          </div>
        )}

        {error && (
          <p className="error-note" role="alert">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}

/** Unified Agents & Roles directory: managed roles Trimtab runs and external MCP/REST agents. */
export function AgentsView() {
  const { user } = useSession();
  const isAdmin = can(user, 'admin');
  const mayPause = can(user, 'approver');
  const toast = useToast();
  const { version, bump } = useRefresh();
  const agentsRes = useResource(`agents:${version}`, api.agents, 10000);
  const casesRes = useResource(`cases:${version}`, api.cases, 3000);
  const runnerRes = useResource(`runner:${version}`, api.runner);
  const policyRes = useResource(`grants:${version}`, api.policy);

  const [filter, setFilter] = useState<AgentFilter>('all');
  const [query, setQuery] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [assignAllOpen, setAssignAllOpen] = useState(false);
  const [secret, setSecret] = useState<SecretBanner | null>(null);
  const [pauseTarget, setPauseTarget] = useState<Agent | null>(null);
  const [rotateTarget, setRotateTarget] = useState<Agent | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const agents = agentsRes.data ?? [];
  const runner = runnerRes.data ?? null;
  const roleIds = new Set(runner?.roles.map((r) => r.id) ?? []);
  const worksByAgent = new Map((runner?.worksWith ?? []).map((entry) => [entry.agentId, entry]));

  const counts = {
    all: agents.length,
    managed: agents.filter((a) => roleIds.has(a.id)).length,
    external: agents.filter((a) => !roleIds.has(a.id)).length,
    paused: agents.filter((a) => a.status !== 'active').length,
  };

  const trimmed = query.trim().toLowerCase();
  const visible = agents.filter((agent) => {
    const isManaged = roleIds.has(agent.id);
    if (filter === 'managed' && !isManaged) return false;
    if (filter === 'external' && isManaged) return false;
    if (filter === 'paused' && agent.status === 'active') return false;
    if (!trimmed) return true;
    const works = worksByAgent.get(agent.id);
    return (
      agent.id.toLowerCase().includes(trimmed) ||
      agent.description.toLowerCase().includes(trimmed) ||
      (works?.runtime.toLowerCase().includes(trimmed) ?? false) ||
      (works?.model?.toLowerCase().includes(trimmed) ?? false)
    );
  });

  async function resume(agent: Agent) {
    setBusyId(agent.id);
    setActionError(null);
    try {
      await api.resumeAgent(agent.id);
      toast.success(`Agent ${agent.id} resumed.`);
      bump();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function confirmPause(reason: string) {
    if (!pauseTarget) return;
    const target = pauseTarget;
    setBusyId(target.id);
    setActionError(null);
    try {
      await api.pauseAgent(target.id, reason);
      setPauseTarget(null);
      toast.info(`Agent ${target.id} paused.`);
      bump();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function confirmRotate() {
    if (!rotateTarget) return;
    const target = rotateTarget;
    setBusyId(target.id);
    setActionError(null);
    try {
      const { token } = await api.rotateAgentToken(target.id);
      setRotateTarget(null);
      setSecret({
        title: `New token for agent ${target.id}`,
        value: token,
        mcpUrl: `${window.location.origin}/mcp`,
      });
      toast.success(`Issued a new token for ${target.id}.`);
      bump();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <PageHeader
        title="Agents"
        subtitle="Follow current work and inspect registered agents, roles and permissions."
        actions={
          isAdmin && (
            <div className="row" style={{ gap: 8 }}>
              <button type="button" className="button" disabled={!runner || !agentsRes.data || !!agentsRes.error || !!runnerRes.error} onClick={() => setAssignAllOpen(true)}>
                Set model for all
              </button>
              <button type="button" className="button primary" onClick={() => setAddOpen(true)}>
                <PlusIcon size={14} /> Add agent
              </button>
            </div>
          )
        }
      />

      {policyRes.error && <ErrorNote error={policyRes.error} />}
      {secret && (
        <div className="stack-sm" style={{ marginBottom: 18 }}>
          <SecretNotice title={secret.title} secret={secret.value} onDone={() => setSecret(null)} />
          {secret.mcpUrl && (
            <div className="card card-pad">
              <p className="small">
                <strong>MCP endpoint:</strong> <code>{secret.mcpUrl}</code> · Pass header{' '}
                <code>Authorization: Bearer &lt;token&gt;</code>.
              </p>
            </div>
          )}
        </div>
      )}

      <LiveCases resource={casesRes} />
      {mayPause && agents.length > 0 && <p className="small muted" style={{ marginBottom: 12 }}>
        Pausing an agent blocks its access to Trimtab and stops its managed runs. Stop external workflows at the source.
      </p>}
      {agentsRes.error && <ErrorNote error={agentsRes.error} />}
      {actionError && (
        <p className="error-note" role="alert">
          {actionError}
        </p>
      )}

      {agents.length > 0 && (
        <div className="toolbar" style={{ marginBottom: 16 }}>
          <div className="search-box" style={{ flex: '1 1 240px', maxWidth: 360 }}>
            <SearchIcon size={15} />
            <input
              type="search"
              className="search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search agents, descriptions, models…"
              aria-label="Search agents"
            />
          </div>
          <Tabs
            active={filter}
            onChange={setFilter}
            tabs={[
              { id: 'all', label: 'All', count: counts.all },
              { id: 'managed', label: 'Managed roles', count: counts.managed },
              { id: 'external', label: 'External', count: counts.external },
              ...(counts.paused > 0 ? [{ id: 'paused' as const, label: 'Paused', count: counts.paused }] : []),
            ]}
          />
        </div>
      )}

      {agentsRes.data && agents.length === 0 && (
        <Empty title="No agents yet.">
          {isAdmin ? 'Click "Add agent" to create a managed role or register an external agent.' : 'An admin registers agents here.'}
        </Empty>
      )}

      {agents.length > 0 && visible.length === 0 && (
        <Empty title="No matching agents.">Try clearing the search query or switching tabs.</Empty>
      )}

      {visible.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Agent</th>
                <th>Type</th>
                <th>Runtime &amp; model</th>
                <th>Access</th>
                <th>Token</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {visible.map((agent) => {
                const isManaged = roleIds.has(agent.id);
                const works = worksByAgent.get(agent.id);
                const unavailable = isManaged && works && !runtimeStatus(runner, works.runtime);
                const busy = busyId === agent.id;
                return (
                  <tr key={agent.id}>
                    <td className="wide">
                      <a href={`#/agents/${encodeURIComponent(agent.id)}`}>
                        <strong>
                          <code>{agent.id}</code>
                        </strong>
                      </a>
                      {agent.description && <p className="muted small">{agent.description}</p>}
                      {policyRes.data?.agents && !policyRes.data.agents[agent.id]?.may?.length && (
                        <a className="small" href={`#/agents/${encodeURIComponent(agent.id)}/access`}>Missing permissions</a>
                      )}
                    </td>
                    <td className="nowrap">
                      <StatusPill
                        tone={isManaged ? 'info' : 'simulated'}
                        label={isManaged ? 'Managed role' : 'External'}
                      />
                    </td>
                    <td className="works-with">
                      {works ? (
                        <>
                          <WorksWith runtime={works.runtime} model={works.model} />
                          {unavailable && (
                            <p className="muted small">
                              Runtime unavailable · {isAdmin ? <a href="#/settings/runtimes">enable in Settings</a> : 'ask an administrator'}
                            </p>
                          )}
                        </>
                      ) : (
                        <span className="muted">Not recorded</span>
                      )}
                    </td>
                    <td>
                      <AgentStatusBadge status={agent.status} />
                      {agent.pausedReason && <p className="muted small">{agent.pausedReason}</p>}
                    </td>
                    <td className="muted nowrap small">
                      {agent.hasToken && agent.tokenCreatedAt ? (
                        <>
                          Issued <Time iso={agent.tokenCreatedAt} />
                        </>
                      ) : (
                        'None'
                      )}
                    </td>
                    <td className="nowrap">
                      <div className="row">
                        <a className="button small" href={`#/agents/${encodeURIComponent(agent.id)}`}>
                          {isAdmin ? 'Configure' : 'Inspect'}
                        </a>
                        {mayPause && (
                          <button
                            type="button"
                            className="button small"
                            disabled={busy}
                            onClick={() => (agent.status === 'active' ? setPauseTarget(agent) : void resume(agent))}
                          >
                            {agent.status === 'active' ? 'Pause' : 'Resume'}
                          </button>
                        )}
                        {isAdmin && (
                          <button
                            type="button"
                            className="button small ghost"
                            disabled={busy}
                            onClick={() => setRotateTarget(agent)}
                          >
                            {agent.hasToken ? 'Rotate token' : 'Issue token'}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {addOpen && (
        <AddAgentDrawer
          open
          onClose={() => setAddOpen(false)}
          onRoleCreated={(createdId) => {
            toast.success(`Created ${createdId}. Check its permissions before starting a run.`);
            window.location.hash = `#/agents/${encodeURIComponent(createdId)}/access`;
            bump();
          }}
          onExternalRegistered={(registered) => {
            setSecret(registered);
            toast.success('External agent registered.');
            bump();
          }}
        />
      )}

      {isAdmin && assignAllOpen && (
        <AssignAllModal
          open={assignAllOpen}
          runner={runner}
          managedIds={[...roleIds].sort()}
          allIds={[...new Set([...roleIds, ...agents.map(agent => agent.id)])].filter(id => id !== 'trimtab').sort()}
          onApplied={(updatedCount, rt, mdl) => {
            setAssignAllOpen(false);
            toast.success(`Updated ${updatedCount} ${updatedCount === 1 ? 'agent' : 'agents'} to ${RUNTIME_NAMES[rt]}${mdl ? ` (${mdl})` : ''}.`);
            bump();
          }}
          onClose={() => setAssignAllOpen(false)}
        />
      )}

      <PromptDialog
        open={pauseTarget !== null}
        title={pauseTarget ? `Pause ${pauseTarget.id}?` : 'Pause agent'}
        description="Trimtab refuses this agent’s tokens, stops its managed runs and holds its approved actions. External workflows may keep running without reporting. Stop them at the source."
        label="Reason for pausing"
        placeholder="e.g. Investigating repeated errors"
        confirmLabel="Pause agent"
        danger
        busy={pauseTarget !== null && busyId === pauseTarget.id}
        error={actionError}
        onSubmit={confirmPause}
        onCancel={() => {
          setPauseTarget(null);
          setActionError(null);
        }}
      />

      <ConfirmDialog
        open={rotateTarget !== null}
        title={rotateTarget ? `${rotateTarget.hasToken ? 'Rotate' : 'Issue'} token for ${rotateTarget.id}?` : 'Issue token'}
        message={
          rotateTarget?.hasToken
            ? 'The current token stops working immediately. The new token is shown once.'
            : 'Creates a Bearer token for this agent to connect over MCP or REST. Shown once.'
        }
        confirmLabel={rotateTarget?.hasToken ? 'Rotate token' : 'Issue token'}
        danger={Boolean(rotateTarget?.hasToken)}
        busy={rotateTarget !== null && busyId === rotateTarget.id}
        onConfirm={confirmRotate}
        onCancel={() => setRotateTarget(null)}
      />
    </>
  );
}
