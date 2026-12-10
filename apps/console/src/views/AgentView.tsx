import type {
  AgentRuntime,
  PolicyCatalogView,
  PolicyVersionWithSource,
  RoleConfigView,
  RoleImprovementOverview,
  RoleImprovementProposal,
  TrackRecordWithRamp,
} from '@trimtab/core';
import { AGENT_RUNTIMES, RUNTIME_NAMES, TRIMTAB_AGENT_ID } from '@trimtab/core/domain';
import type { AgentGrant, Capability, Policy } from '@trimtab/policy';
import { applyPolicyDraft, parsePolicyDraft } from '@trimtab/policy/codec';
import { useState, type FormEvent } from 'react';
import { api, type EffectiveAssignment, type RunnerInfo } from '../api.ts';
import { AgentCapabilityEditor } from '../components/AgentCapabilityEditor.tsx';
import { AssignmentForm, WorksWith } from '../components/AgentAssignments.tsx';
import { ModelField } from '../components/ModelField.tsx';
import { PolicyDiff } from '../components/PolicyDiff.tsx';
import { SecretNotice } from '../components/SecretNotice.tsx';
import { AgentStatusBadge, StatusBadge } from '../components/badges.tsx';
import { Empty, ErrorNote, PageHeader } from '../components/page.tsx';
import { KeyIcon, TrashIcon } from '../components/ui/Icons.tsx';
import { ConfirmDialog, Modal, PromptDialog } from '../components/ui/Modal.tsx';
import { Disclosure, StatusPill, Switch, Tabs } from '../components/ui/Primitives.tsx';
import { useToast } from '../components/ui/Toast.tsx';
import { ActorName, Time } from '../components/values.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { can, useSession } from '../lib/session.ts';

const STANDARD_TOOLS = ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash'] as const;

type AgentTab = 'overview' | 'role' | 'runtime' | 'access';

function capabilityLabel(capability: Capability): string {
  const limits = Object.entries(capability.target).map(([field, pattern]) => `${field} ${pattern}`);
  return limits.length > 0 ? `${capability.match} (${limits.join(', ')})` : capability.match;
}

function RoleEditorSection({
  agentId,
  agentDescription,
  role,
  onSaved,
}: {
  agentId: string;
  agentDescription: string;
  role: RoleConfigView | null;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [description, setDescription] = useState(role?.description ?? agentDescription);
  const [runtime, setRuntime] = useState<AgentRuntime>(role?.runtime ?? 'claude-code');
  const [model, setModel] = useState(role?.model ?? '');
  const [tools, setTools] = useState<string[]>(role?.tools ?? ['Read', 'Glob', 'Grep']);
  const [allowText, setAllowText] = useState((role?.allow ?? []).join('\n'));
  const [workspace, setWorkspace] = useState(role?.workspace ?? false);
  const [instructions, setInstructions] = useState(role?.instructions ?? '');
  const [rawMarkdown, setRawMarkdown] = useState(role?.rawMarkdown ?? '');
  const [busy, setBusy] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function toggleTool(tool: string) {
    setTools((prev) => (prev.includes(tool) ? prev.filter((t) => t !== tool) : [...prev, tool]));
  }

  async function saveStructured(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const allow = allowText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    try {
      const updated = await api.upsertRoleConfig(agentId, {
        description: description.trim(),
        runtime,
        model: model.trim() || null,
        tools,
        allow,
        workspace,
        instructions: instructions.trim(),
      });
      const saved = updated.roles.find((r) => r.id === agentId);
      if (saved) setRawMarkdown(saved.rawMarkdown);
      toast.success(`Role definition for ${agentId} saved.`);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveRaw(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const updated = await api.upsertRoleConfig(agentId, { rawMarkdown });
      const saved = updated.roles.find((r) => r.id === agentId);
      if (saved) {
        setDescription(saved.description);
        setRuntime(saved.runtime);
        setModel(saved.model ?? '');
        setTools(saved.tools);
        setAllowText(saved.allow.join('\n'));
        setWorkspace(saved.workspace);
        setInstructions(saved.instructions);
        setRawMarkdown(saved.rawMarkdown);
      }
      toast.success(`Raw role Markdown for ${agentId} saved.`);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function deleteRole() {
    setBusy(true);
    setError(null);
    try {
      await api.deleteRoleConfig(agentId);
      setDeleteOpen(false);
      toast.info(role?.source === 'override' ? `Reverted ${agentId} to file definition.` : `Removed role definition for ${agentId}.`);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      {!role && (
        <div className="callout info">
          <strong>External agent.</strong> This agent has no managed role definition yet. Save the form below if you want Trimtab to be able to launch runs for <code>{agentId}</code>.
        </div>
      )}

      <form className="card card-pad stack" onSubmit={saveStructured}>
        <div className="row-between">
          <div>
            <h3>Role &amp; Instructions</h3>
            <p className="muted small">
              {role
                ? `Source: ${role.source}${role.baseFile ? ` (${role.baseFile})` : ''}`
                : 'Define tools, workspace access, and system prompt for managed runs.'}
            </p>
          </div>
          {role && (role.source === 'console' || role.source === 'override') && (
            <button type="button" className="button small ghost" disabled={busy} onClick={() => setDeleteOpen(true)}>
              <TrashIcon size={14} /> {role.source === 'override' ? 'Revert to file' : 'Remove role'}
            </button>
          )}
        </div>

        <label className="field">
          <span className="field-label">Description</span>
          <input value={description} onChange={(e) => setDescription(e.target.value)} required disabled={busy} />
        </label>

        <div className="field-row">
          <label className="field">
            <span className="field-label">Role default runtime</span>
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
          <span className="field-label">Local tools</span>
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
          description="Give this role a cloned repository workspace during runs."
        />

        <label className="field">
          <span className="field-label">Additional allow patterns (optional, one per line)</span>
          <textarea
            rows={3}
            className="mono"
            value={allowText}
            onChange={(e) => setAllowText(e.target.value)}
            placeholder="Bash(npm test)"
            disabled={busy}
          />
        </label>

        <label className="field">
          <span className="field-label">System prompt / instructions</span>
          <textarea
            rows={10}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            required
            disabled={busy}
          />
        </label>

        {error && (
          <p className="error-note" role="alert">
            {error}
          </p>
        )}

        <div className="row">
          <button type="submit" className="button primary" disabled={busy}>
            {busy ? 'Saving…' : role ? 'Save role' : 'Create managed role'}
          </button>
        </div>
      </form>

      {role && (
        <Disclosure title="Advanced: Raw role Markdown">
          <form className="stack" onSubmit={saveRaw}>
            <textarea
              className="code-text"
              rows={14}
              value={rawMarkdown}
              onChange={(e) => setRawMarkdown(e.target.value)}
              disabled={busy}
            />
            <div className="row">
              <button type="submit" className="button small primary" disabled={busy || !rawMarkdown.trim()}>
                Save raw Markdown
              </button>
            </div>
          </form>
        </Disclosure>
      )}

      <ConfirmDialog
        open={deleteOpen}
        title={role?.source === 'override' ? `Revert ${agentId} to file?` : `Remove managed role ${agentId}?`}
        message={
          role?.source === 'override'
            ? 'Removes the console override and reloads this role from the server file.'
            : 'Trimtab will no longer launch managed runs for this agent. Its registered agent record and audit history remain intact.'
        }
        confirmLabel={role?.source === 'override' ? 'Revert to file' : 'Remove role'}
        danger={role?.source !== 'override'}
        busy={busy}
        onConfirm={deleteRole}
        onCancel={() => setDeleteOpen(false)}
      />
    </div>
  );
}

function RuntimeAssignmentSection({
  agentId,
  runner,
  isManaged,
  current,
}: {
  agentId: string;
  runner: RunnerInfo;
  isManaged: boolean;
  current: EffectiveAssignment | null;
}) {
  const toast = useToast();
  const starting: EffectiveAssignment = current ?? {
    runtime: 'claude-code',
    model: null,
    pricing: null,
    assigned: null,
  };

  return (
    <div className="card card-pad stack">
      <div>
        <h3>Runtime &amp; Model assignment</h3>
        <p className="muted small">
          {isManaged
            ? 'Overrides the role default runtime and model for future Trimtab runs. Recorded in the audit log.'
            : 'Records which runtime and model this external agent runs on for audit and visibility.'}
        </p>
      </div>
      {current && (
        <dl className="facts">
          <div>
            <dt>Currently effective</dt>
            <dd>
              <WorksWith runtime={current.runtime} model={current.model} />
            </dd>
          </div>
          <div>
            <dt>Source</dt>
            <dd>
              {current.assigned ? (
                <>
                  Assigned by <ActorName actor={current.assigned.assignedBy} /> <Time iso={current.assigned.assignedAt} />
                </>
              ) : (
                'From role definition'
              )}
            </dd>
          </div>
        </dl>
      )}
      <AssignmentForm
        agentId={agentId}
        current={starting}
        runner={runner}
        startedByTrimtab={isManaged}
        onDone={() => toast.success(`Assignment updated for ${agentId}.`)}
      />
    </div>
  );
}

function InlineAgentCapabilityEditor({
  agentId,
  onCancel,
  onApplied,
}: {
  agentId: string;
  onCancel: () => void;
  onApplied: () => void;
}) {
  const toast = useToast();
  const activeRes = useResource(`agent-policy-source:${agentId}`, async () => {
    const [newest] = await api.policyVersions();
    return newest ? api.policyVersion(newest.seq) : null;
  });
  const catalogRes = useResource('policy-catalog', api.policyCatalog);
  const [nextGrant, setNextGrant] = useState<AgentGrant | null>(null);
  const [reason, setReason] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [modalReason, setModalReason] = useState('');
  const [busy, setBusy] = useState<'propose' | 'activate' | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (activeRes.error) return <ErrorNote error={activeRes.error} />;
  if (catalogRes.error) return <ErrorNote error={catalogRes.error} />;
  if (!activeRes.data || !catalogRes.data) return <p className="muted small">Loading policy editor…</p>;

  const base: PolicyVersionWithSource = activeRes.data;
  const catalog: PolicyCatalogView = catalogRes.data;
  const parsed = parsePolicyDraft(base.source);
  if (parsed.agents === null) {
    return (
      <p className="hint">
        The active policy is currently unrestricted (no <code>agents</code> section).{' '}
        <a href={`#/policy?edit=capabilities&agent=${encodeURIComponent(agentId)}`}>Open in Policy Editor →</a> to switch to per-agent grants.
      </p>
    );
  }

  const currentGrant = nextGrant ?? parsed.agents[agentId] ?? { may: [] };
  const updatedSource = applyPolicyDraft(base.source, {
    ...parsed,
    agents: { ...parsed.agents, [agentId]: currentGrant },
  });
  const hasChanges = updatedSource !== base.source;
  const directAllowed = catalog.directActivationAllowed;

  async function submitPropose(event: FormEvent) {
    event.preventDefault();
    if (!hasChanges || !reason.trim()) return;
    setBusy('propose');
    setError(null);
    try {
      const action = await api.proposePolicyChange(updatedSource, reason.trim());
      toast.success('Policy change proposed for T3 approval.');
      window.location.hash = `#/cases/${action.caseId}`;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(null);
    }
  }

  async function submitActivate(event: FormEvent) {
    event.preventDefault();
    if (!modalReason.trim()) return;
    setBusy('activate');
    setError(null);
    try {
      const activated = await api.activatePolicy(updatedSource, base.seq, modalReason.trim());
      setConfirmOpen(false);
      setBusy(null);
      toast.success(`Updated capabilities for ${agentId} (policy version ${activated.seq}).`);
      onApplied();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(null);
    }
  }

  return (
    <div className="stack" style={{ paddingTop: 10, borderTop: '1px solid var(--border)' }}>
      <AgentCapabilityEditor
        agentId={agentId}
        grant={currentGrant}
        actionTypes={catalog.actionTypes}
        disabled={busy !== null}
        onChange={setNextGrant}
      />

      {hasChanges && <PolicyDiff before={base.source} after={updatedSource} label={`Compared with version ${base.seq}`} />}

      <form className="stack-sm" onSubmit={submitPropose}>
        <label className="field">
          <span>Reason for capability change</span>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={`e.g. Grant ${agentId} capabilities needed for its role`}
            maxLength={2000}
            disabled={busy !== null}
          />
        </label>
        {error && (
          <p className="error-note" role="alert">
            {error}
          </p>
        )}
        <div className="decision-buttons">
          {directAllowed && (
            <button
              type="button"
              className="button primary"
              disabled={busy !== null || !hasChanges}
              onClick={() => {
                setError(null);
                setModalReason(reason.trim() || `Update capabilities for ${agentId}`);
                setConfirmOpen(true);
              }}
            >
              Activate directly (Admin)
            </button>
          )}
          <button
            type="submit"
            className={directAllowed ? 'button' : 'button primary'}
            disabled={busy !== null || !hasChanges || !reason.trim()}
          >
            {busy === 'propose' ? 'Proposing…' : 'Propose change (T3)'}
          </button>
          <button type="button" className="button" onClick={onCancel} disabled={busy !== null}>
            Cancel
          </button>
        </div>
      </form>

      {confirmOpen && (
        <Modal
          open
          wide
          title={`Activate capabilities for ${agentId}?`}
          subtitle={
            catalog.directActivationForced
              ? 'Direct activation is enabled for this environment.'
              : 'Solo-admin mode: takes effect immediately and writes an audit entry under your account.'
          }
          onClose={busy === 'activate' ? () => undefined : () => setConfirmOpen(false)}
          footer={
            <>
              <button type="button" className="button" onClick={() => setConfirmOpen(false)} disabled={busy === 'activate'}>
                Cancel
              </button>
              <button type="submit" form="inline-activate-cap-form" className="button primary" disabled={busy === 'activate' || !modalReason.trim()}>
                {busy === 'activate' ? 'Activating…' : 'Activate policy now'}
              </button>
            </>
          }
        >
          <form id="inline-activate-cap-form" className="stack" onSubmit={submitActivate}>
            <label className="field">
              <span>Reason</span>
              <input value={modalReason} onChange={(e) => setModalReason(e.target.value)} required maxLength={2000} disabled={busy === 'activate'} />
            </label>
            <PolicyDiff before={base.source} after={updatedSource} label="Changes to be activated" />
            {error && (
              <p className="error-note" role="alert">
                {error}
              </p>
            )}
          </form>
        </Modal>
      )}
    </div>
  );
}

function PermissionsAccessSection({
  agentId,
  hasToken,
  tokenCreatedAt,
  policy,
  isAdmin,
  isManaged,
  onRotate,
  onUpdated,
}: {
  agentId: string;
  hasToken: boolean;
  tokenCreatedAt: string | null;
  policy: Policy | null;
  isAdmin: boolean;
  isManaged: boolean;
  onRotate: () => void;
  onUpdated: () => void;
}) {
  const [editingInline, setEditingInline] = useState(false);
  const grant = policy?.agents ? policy.agents[agentId] : undefined;
  const mcpUrl = `${window.location.origin}/mcp`;
  const policyEditorHref = `#/policy?edit=capabilities&agent=${encodeURIComponent(agentId)}`;
  const canEditInline = isAdmin && agentId !== TRIMTAB_AGENT_ID;

  return (
    <div className="stack">
      <div className="card card-pad stack">
        <div className="row-between">
          <div>
            <h3>Policy capabilities</h3>
            <p className="muted small">Action types this agent is allowed to propose under the active governance policy.</p>
          </div>
          <div className="row" style={{ gap: 8 }}>
            {canEditInline && (
              <button type="button" className="button small" onClick={() => setEditingInline((prev) => !prev)}>
                {editingInline ? 'Close inline editor' : 'Edit capabilities'}
              </button>
            )}
            <a className="button small" href={isAdmin ? policyEditorHref : '#/policy'}>
              {isAdmin ? 'Open Policy Editor →' : 'Open Policy →'}
            </a>
          </div>
        </div>

        {!policy ? (
          <p className="muted small">Loading policy…</p>
        ) : !policy.agents ? (
          <p className="muted small">
            The active policy has no <code>agents</code> restrictions, so every registered agent may propose all action types (subject to policy rules and approvals).
          </p>
        ) : !grant || grant.may.length === 0 ? (
          <div className="callout warn">
            <div className="row-between" style={{ gap: 12 }}>
              <div>
                <strong>No capabilities granted.</strong>{' '}
                {isManaged
                  ? `Managed role ${agentId} has zero capabilities in the active policy, so every action it proposes will be denied.`
                  : 'This agent is not listed in the active policy’s agents section, so any action it proposes will be denied.'}
              </div>
              {isAdmin && (
                <a className="button small" href={policyEditorHref}>
                  Edit capabilities →
                </a>
              )}
            </div>
          </div>
        ) : (
          <div className="chips">
            {grant.may.map((cap) => (
              <code key={capabilityLabel(cap)} className="chip">
                {capabilityLabel(cap)}
              </code>
            ))}
          </div>
        )}

        {editingInline && canEditInline && (
          <InlineAgentCapabilityEditor
            agentId={agentId}
            onCancel={() => setEditingInline(false)}
            onApplied={() => {
              setEditingInline(false);
              onUpdated();
            }}
          />
        )}
      </div>

      <div className="card card-pad stack">
        <div className="row-between">
          <div>
            <h3>Authentication &amp; MCP access</h3>
            <p className="muted small">
              {hasToken && tokenCreatedAt ? (
                <>
                  Active Bearer token issued <Time iso={tokenCreatedAt} />.
                </>
              ) : (
                'No external token issued yet. Managed roles receive a short-lived token automatically per run.'
              )}
            </p>
          </div>
          {isAdmin && (
            <button type="button" className="button small" onClick={onRotate}>
              <KeyIcon size={13} /> {hasToken ? 'Rotate token' : 'Issue token'}
            </button>
          )}
        </div>

        <dl className="facts">
          <div>
            <dt>MCP endpoint</dt>
            <dd>
              <code>{mcpUrl}</code>
            </dd>
          </div>
          <div>
            <dt>Auth header</dt>
            <dd>
              <code>Authorization: Bearer &lt;agent-token&gt;</code>
            </dd>
          </div>
        </dl>
      </div>
    </div>
  );
}

/** One agent: unified overview, track record, role instructions, runtime/model assignment, and permissions. */
export function AgentView({ id }: { id: string }) {
  const { user } = useSession();
  const isAdmin = can(user, 'admin');
  const mayPause = can(user, 'approver');
  const toast = useToast();
  const { version, bump } = useRefresh();

  const agentRes = useResource(`agent:${id}:${version}`, () => api.agent(id));
  const recordsRes = useResource(`track-record:${id}:${version}`, () => api.trackRecord(id));
  const improvementsRes = useResource(`improvements:${id}:${version}`, () => api.agentImprovements(id));
  const runnerRes = useResource(`runner:${version}`, api.runner);
  const policyRes = useResource(`policy:${version}`, api.policy);
  const configRes = useResource(`agent-config:${version}:${isAdmin}`, () => (isAdmin ? api.config() : Promise.resolve(null)));

  const [tab, setTab] = useState<AgentTab>('overview');
  const [pauseOpen, setPauseOpen] = useState(false);
  const [rotateOpen, setRotateOpen] = useState(false);
  const [secret, setSecret] = useState<{ title: string; value: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  if (agentRes.error) return <ErrorNote error={agentRes.error} />;
  if (!agentRes.data) return <p className="muted">Loading…</p>;

  const agent = agentRes.data;
  const runner = runnerRes.data ?? null;
  const roleConfig = configRes.data?.roles.find((r) => r.id === id) ?? null;
  const isManaged = Boolean(roleConfig || runner?.roles.some((r) => r.id === id));
  const effective = runner?.worksWith.find((w) => w.agentId === id) ?? null;

  async function toggleResume() {
    setBusy(true);
    setActionError(null);
    try {
      await api.resumeAgent(agent.id);
      toast.success(`Agent ${agent.id} resumed.`);
      bump();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function confirmPause(reason: string) {
    setBusy(true);
    setActionError(null);
    try {
      await api.pauseAgent(agent.id, reason);
      setPauseOpen(false);
      toast.info(`Agent ${agent.id} paused.`);
      bump();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function confirmRotate() {
    setBusy(true);
    setActionError(null);
    try {
      const { token } = await api.rotateAgentToken(agent.id);
      setRotateOpen(false);
      setSecret({ title: `New token for agent ${agent.id}`, value: token });
      toast.success(`New token issued for ${agent.id}.`);
      bump();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const tabItems = [
    { id: 'overview' as const, label: 'Overview & Track Record' },
    ...(isAdmin ? [{ id: 'role' as const, label: 'Role & Instructions' }] : []),
    ...(isAdmin && runner ? [{ id: 'runtime' as const, label: 'Runtime & Model' }] : []),
    { id: 'access' as const, label: 'Permissions & Access' },
  ];

  const activeTab: AgentTab = tabItems.some((item) => item.id === tab) ? tab : 'overview';

  return (
    <>
      <p className="breadcrumb">
        <a href="#/agents">Agents</a> /
      </p>
      <PageHeader
        title={agent.id}
        subtitle={
          <div className="row">
            <AgentStatusBadge status={agent.status} />
            <StatusPill tone={isManaged ? 'info' : 'simulated'} label={isManaged ? 'Managed role' : 'External agent'} />
            {agent.description && <span className="muted">{agent.description}</span>}
          </div>
        }
        actions={
          <div className="row">
            {mayPause && (
              <button
                type="button"
                className="button small"
                disabled={busy}
                onClick={() => (agent.status === 'active' ? setPauseOpen(true) : void toggleResume())}
              >
                {agent.status === 'active' ? 'Pause agent' : 'Resume agent'}
              </button>
            )}
            {isAdmin && (
              <button type="button" className="button small" disabled={busy} onClick={() => setRotateOpen(true)}>
                <KeyIcon size={13} /> {agent.hasToken ? 'Rotate token' : 'Issue token'}
              </button>
            )}
          </div>
        }
      />

      {secret && <SecretNotice title={secret.title} secret={secret.value} onDone={() => setSecret(null)} />}
      {agent.pausedReason && (
        <div className="callout warn" style={{ marginBottom: 16 }}>
          <strong>Agent paused:</strong> {agent.pausedReason}
        </div>
      )}
      {actionError && (
        <p className="error-note" role="alert" style={{ marginBottom: 16 }}>
          {actionError}
        </p>
      )}

      <div style={{ marginBottom: 20 }}>
        <Tabs active={activeTab} onChange={setTab} tabs={tabItems} />
      </div>

      {activeTab === 'overview' && (
        <div className="stack">
          <div className="card card-pad">
            <dl className="facts">
              <div>
                <dt>Runtime &amp; model</dt>
                <dd>{effective ? <WorksWith runtime={effective.runtime} model={effective.model} /> : <span className="muted">Not recorded</span>}</dd>
              </div>
              <div>
                <dt>Registered</dt>
                <dd>
                  <Time iso={agent.createdAt} />
                </dd>
              </div>
              <div>
                <dt>Token</dt>
                <dd>{agent.hasToken && agent.tokenCreatedAt ? <>Issued <Time iso={agent.tokenCreatedAt} /></> : 'None'}</dd>
              </div>
            </dl>
          </div>

          <section className="section" style={{ marginTop: 4 }}>
            <h2>Track record</h2>
            <p className="muted small">
              How people decided on this agent's actions that waited for them. A streak counts approvals in a row without a change, and ends with an
              amendment, a rejection, a failure, an undo or an incident.
            </p>
            {recordsRes.error && <ErrorNote error={recordsRes.error} />}
            {recordsRes.data && recordsRes.data.length === 0 && (
              <Empty title="No decisions yet">Nothing this agent proposed has waited for a person so far.</Empty>
            )}
            {recordsRes.data && recordsRes.data.length > 0 && <TrackRecordTable records={recordsRes.data} />}
          </section>

          <RoleImprovementsSection
            agentId={agent.id}
            overview={improvementsRes.data ?? null}
            error={improvementsRes.error ?? null}
            canPropose={mayPause}
            isAdmin={isAdmin}
            onChanged={bump}
          />
        </div>
      )}

      {activeTab === 'role' && isAdmin && (
        <RoleEditorSection
          key={`${agent.id}-${roleConfig?.rawMarkdown ?? 'none'}`}
          agentId={agent.id}
          agentDescription={agent.description}
          role={roleConfig}
          onSaved={bump}
        />
      )}

      {activeTab === 'runtime' && isAdmin && runner && (
        <RuntimeAssignmentSection
          agentId={agent.id}
          runner={runner}
          isManaged={isManaged}
          current={effective}
        />
      )}

      {activeTab === 'access' && (
        <PermissionsAccessSection
          agentId={agent.id}
          hasToken={agent.hasToken}
          tokenCreatedAt={agent.tokenCreatedAt}
          policy={policyRes.data ?? null}
          isAdmin={isAdmin}
          isManaged={isManaged}
          onRotate={() => setRotateOpen(true)}
          onUpdated={bump}
        />
      )}

      <PromptDialog
        open={pauseOpen}
        title={`Pause ${agent.id}?`}
        description="Its tokens are refused immediately, active runs stop, and approved actions wait until it is resumed."
        label="Reason for pausing"
        placeholder="e.g. Investigating unexpected proposals"
        confirmLabel="Pause agent"
        danger
        busy={busy}
        error={actionError}
        onSubmit={confirmPause}
        onCancel={() => {
          setPauseOpen(false);
          setActionError(null);
        }}
      />

      <ConfirmDialog
        open={rotateOpen}
        title={`${agent.hasToken ? 'Rotate' : 'Issue'} token for ${agent.id}?`}
        message={
          agent.hasToken
            ? 'The current token stops working immediately. The new token is shown once.'
            : 'Creates a Bearer token for this agent to connect over MCP or REST. Shown once.'
        }
        confirmLabel={agent.hasToken ? 'Rotate token' : 'Issue token'}
        danger={agent.hasToken}
        busy={busy}
        onConfirm={confirmRotate}
        onCancel={() => setRotateOpen(false)}
      />
    </>
  );
}

function TrackRecordTable({ records }: { records: TrackRecordWithRamp[] }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Action type</th>
            <th>Streak</th>
            <th>Trust ramp</th>
            <th className="num">Approved unchanged</th>
            <th className="num">Amended</th>
            <th className="num">Rejected</th>
            <th className="num">Failed</th>
            <th className="num">Undone</th>
            <th className="num">In incidents</th>
          </tr>
        </thead>
        <tbody>
          {records.map((record) => (
            <tr key={record.type}>
              <td>
                <code>{record.type}</code>
              </td>
              <td className="nowrap">{record.ramp.after === null ? record.streak.count : `${record.streak.count} of ${record.ramp.after}`}</td>
              <td>
                <RampState record={record} />
              </td>
              <td className="num">{record.approvedUnchanged}</td>
              <td className="num">{record.amended}</td>
              <td className="num">{record.rejected}</td>
              <td className="num">{record.failed}</td>
              <td className="num">{record.undone}</td>
              <td className="num">{record.inIncident}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RampState({ record }: { record: TrackRecordWithRamp }) {
  const { after, proposal } = record.ramp;
  if (proposal) {
    return (
      <span className="nowrap">
        <a href={`#/cases/${proposal.caseId}`}>proposed</a> <StatusBadge status={proposal.status} />
      </span>
    );
  }
  if (after === null) return <span className="muted">not for this type</span>;
  return <span className="muted">{after - record.streak.count} more to go</span>;
}

function RoleImprovementsSection({
  agentId,
  overview,
  error,
  canPropose,
  isAdmin,
  onChanged,
}: {
  agentId: string;
  overview: RoleImprovementOverview | null;
  error: Error | null;
  canPropose: boolean;
  isAdmin: boolean;
  onChanged: () => void;
}) {
  const toast = useToast();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [deciding, setDeciding] = useState<{ proposal: RoleImprovementProposal; approve: boolean } | null>(null);

  async function draftImprovement(minCount: number) {
    setBusyId('draft');
    setFormError(null);
    try {
      await api.proposeRoleImprovement(agentId, { minCount });
      toast.success(`Drafted role improvement proposal for ${agentId}.`);
      onChanged();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function confirmDecision(comment: string) {
    if (!deciding) return;
    setBusyId(deciding.proposal.id);
    setFormError(null);
    try {
      if (deciding.approve) {
        await api.approveRoleImprovement(deciding.proposal.id, comment.trim() || undefined);
        toast.success(`Applied role improvement to ${agentId}.`);
      } else {
        await api.rejectRoleImprovement(deciding.proposal.id, comment.trim() || undefined);
        toast.info(`Rejected role improvement proposal for ${agentId}.`);
      }
      setDeciding(null);
      onChanged();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  const recurringCount = overview?.patterns.filter((pattern) => pattern.totalCount >= 2).length ?? 0;
  const anyPatterns = (overview?.patterns.length ?? 0) > 0;

  return (
    <section className="section" style={{ marginTop: 4 }}>
      <div className="row-between" style={{ gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h2>Learning &amp; role improvements</h2>
          <p className="muted small">
            Recurring human amendments and rejections surface concrete diffs to improve this role&apos;s instructions. Applying an update requires
            admin approval and is recorded in the audit log.
          </p>
        </div>
        {canPropose && overview?.hasRoleDefinition && anyPatterns && (
          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="button small primary"
              disabled={busyId !== null}
              onClick={() => void draftImprovement(recurringCount > 0 ? 2 : 1)}
            >
              {busyId === 'draft' ? 'Drafting…' : recurringCount > 0 ? 'Draft improvement from patterns' : 'Draft improvement'}
            </button>
          </div>
        )}
      </div>

      {error && <ErrorNote error={error} />}
      {formError && (
        <p className="error-note" role="alert">
          {formError}
        </p>
      )}

      {overview && overview.patterns.length === 0 && overview.proposals.length === 0 && (
        <Empty title="No correction patterns yet">
          Human amendments and rejections on this agent&apos;s proposals will appear here as evidence for role improvements.
        </Empty>
      )}

      {overview && overview.patterns.length > 0 && (
        <div className="stack-sm">
          {overview.patterns.map((pattern) => (
            <div key={pattern.actionType} className="card card-pad stack-sm">
              <div className="row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
                <div className="row" style={{ gap: 8 }}>
                  <code>{pattern.actionType}</code>
                  <StatusPill
                    tone={pattern.totalCount >= 2 ? 'warning' : 'info'}
                    label={`${pattern.totalCount} ${pattern.totalCount === 1 ? 'correction' : 'corrections'}`}
                  />
                  {pattern.amendedCount > 0 && <span className="muted small">{pattern.amendedCount} amended</span>}
                  {pattern.rejectedCount > 0 && <span className="muted small">{pattern.rejectedCount} rejected</span>}
                </div>
                {pattern.amendedFields.length > 0 && (
                  <div className="chips">
                    {pattern.amendedFields.map((field) => (
                      <code key={field} className="chip">
                        {field}
                      </code>
                    ))}
                  </div>
                )}
              </div>
              <p className="small" style={{ margin: 0 }}>
                {pattern.suggestedGuideline}
              </p>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <span className="muted small">Evidence:</span>
                {pattern.examples.slice(0, 6).map((ex) => (
                  <a key={ex.actionId} href={`#/cases/${ex.caseId}`} className="chip" title={ex.comment ?? ex.kind}>
                    {ex.caseNumber !== null ? `TT-${ex.caseNumber}` : ex.actionId.slice(0, 8)} ({ex.kind})
                  </a>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {overview && overview.proposals.length > 0 && (
        <div className="stack" style={{ marginTop: 12 }}>
          <h3>Role improvement proposals</h3>
          {overview.proposals.map((proposal) => (
            <div key={proposal.id} className="card card-pad stack-sm">
              <div className="row-between" style={{ gap: 12, flexWrap: 'wrap' }}>
                <div>
                  <div className="row" style={{ gap: 8 }}>
                    <StatusPill
                      tone={proposal.status === 'approved' ? 'connected' : proposal.status === 'rejected' ? 'error' : 'warning'}
                      label={proposal.status}
                    />
                    <strong>{proposal.summary}</strong>
                  </div>
                  <p className="muted small" style={{ marginTop: 4 }}>
                    Proposed by <ActorName actor={proposal.createdBy} /> <Time iso={proposal.createdAt} />
                    {proposal.evidenceActionIds.length > 0 && ` · ${proposal.evidenceActionIds.length} evidence action(s)`}
                    {proposal.decidedBy && proposal.decidedAt && (
                      <>
                        {' · '}
                        {proposal.status === 'approved' ? 'Approved' : 'Rejected'} by <ActorName actor={proposal.decidedBy} />{' '}
                        <Time iso={proposal.decidedAt} />
                      </>
                    )}
                  </p>
                  {proposal.decisionComment && <p className="small muted">Note: {proposal.decisionComment}</p>}
                </div>
                {isAdmin && proposal.status === 'pending' && (
                  <div className="row" style={{ gap: 8 }}>
                    <button
                      type="button"
                      className="button small primary"
                      disabled={busyId !== null}
                      onClick={() => setDeciding({ proposal, approve: true })}
                    >
                      Approve &amp; apply
                    </button>
                    <button
                      type="button"
                      className="button small"
                      disabled={busyId !== null}
                      onClick={() => setDeciding({ proposal, approve: false })}
                    >
                      Reject
                    </button>
                  </div>
                )}
              </div>
              <PolicyDiff
                before={proposal.baseMarkdown}
                after={proposal.proposedMarkdown}
                label={`Proposed changes to agents/roles/${agentId}.md`}
              />
            </div>
          ))}
        </div>
      )}

      <PromptDialog
        open={deciding !== null}
        title={deciding?.approve ? `Approve & apply role update for ${agentId}?` : `Reject role update for ${agentId}?`}
        description={
          deciding?.approve
            ? 'Updates the managed role instructions immediately (recorded in the audit log).'
            : 'Marks this proposal rejected without changing the role definition.'
        }
        label="Optional note"
        placeholder={deciding?.approve ? 'e.g. Verified guidelines match team conventions' : 'e.g. Too broad for this role'}
        confirmLabel={deciding?.approve ? 'Approve & apply' : 'Reject proposal'}
        danger={deciding?.approve === false}
        required={false}
        busy={busyId !== null}
        error={formError}
        onSubmit={confirmDecision}
        onCancel={() => {
          setDeciding(null);
          setFormError(null);
        }}
      />
    </section>
  );
}
