import type {
  Action,
  Agent,
  PolicyCatalogView,
  PolicySimulationResult,
  PolicyValidationResult,
  PolicyVersionWithSource,
  RiskTier,
} from '@trimtab/core';
import { isAgentId, RISK_TIERS, TRIMTAB_AGENT_ID } from '@trimtab/core/domain';
import type {
  AgentGrant,
  Breaker,
  BreakerCondition,
  BreakerScope,
  Budget,
  BudgetPeriod,
  Capability,
  CostBudget,
  CostPeriod,
  Decision,
  PolicyRule,
  TrustRamp,
} from '@trimtab/policy';
import {
  applyPolicyDraft,
  BREAKER_CONDITIONS,
  BREAKER_SCOPES,
  BUDGET_PERIODS,
  COST_PERIODS,
  DECISIONS,
  parsePolicyDraft,
  validatePolicyDraft,
  type PolicyDraft,
} from '@trimtab/policy/codec';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { useResource } from '../lib/resource.ts';
import { AgentCapabilityEditor } from './AgentCapabilityEditor.tsx';
import { TierBadge } from './badges.tsx';
import { ErrorNote } from './page.tsx';
import { PolicyDiff } from './PolicyDiff.tsx';
import { PlusIcon, TrashIcon, XIcon } from './ui/Icons.tsx';
import { Modal } from './ui/Modal.tsx';
import { Disclosure, StatusPill, Switch, Tabs } from './ui/Primitives.tsx';

export type PolicyEditorTab = 'capabilities' | 'rules' | 'budgets' | 'yaml';

export interface PolicyEditorProps {
  initialTab?: PolicyEditorTab;
  initialAgentId?: string;
  /** Optional custom proposal function (e.g. for Incident follow-up policy changes). */
  propose?: (source: string, summary: string) => Promise<Action>;
  /** Whether direct admin activation may be offered when solo-admin / opt-in is enabled. */
  allowDirectActivate?: boolean;
  onActivated?: (version: PolicyVersionWithSource) => void;
  onProposed?: (action: Action) => void;
  onCancel: () => void;
}

const COMMON_RULE_PATTERNS = ['**.read', '**.list', '**.undo', '**.delete', 'payment.**', '**'] as const;

function capabilityChipLabel(capability: Capability): string {
  const limits = Object.entries(capability.target).map(([field, pattern]) => `${field} ${pattern}`);
  return limits.length > 0 ? `${capability.match} (${limits.join(', ')})` : capability.match;
}

function RuleTargetEditor({
  target,
  availableFields,
  disabled,
  onChange,
}: {
  target: Record<string, string> | undefined;
  availableFields: readonly string[];
  disabled?: boolean;
  onChange: (nextTarget: Record<string, string> | undefined) => void;
}) {
  const entries = Object.entries(target ?? {});
  const [adding, setAdding] = useState(false);
  const [field, setField] = useState(availableFields[0] ?? '');
  const [pattern, setPattern] = useState('');

  function commitAdd() {
    const cleanField = field.trim();
    const cleanPattern = pattern.trim();
    if (!cleanField || !cleanPattern) return;
    onChange({ ...(target ?? {}), [cleanField]: cleanPattern });
    setPattern('');
    setAdding(false);
  }

  return (
    <div className="cap-constraints">
      {entries.map(([key, value]) => (
        <span key={key} className="cap-constraint-chip">
          <code className="cap-constraint-key">{key}:</code>
          <input
            aria-label={`Rule target pattern for ${key}`}
            value={value}
            disabled={disabled}
            onChange={(e) => onChange({ ...(target ?? {}), [key]: e.target.value })}
            className="cap-constraint-input"
          />
          {!disabled && (
            <button
              type="button"
              className="icon-btn cap-constraint-remove"
              aria-label={`Remove rule target ${key}`}
              onClick={() => {
                const next = { ...(target ?? {}) };
                delete next[key];
                onChange(Object.keys(next).length > 0 ? next : undefined);
              }}
            >
              <XIcon size={12} />
            </button>
          )}
        </span>
      ))}
      {!disabled &&
        (adding ? (
          <span className="cap-constraint-adder">
            {availableFields.length > 0 ? (
              <select value={field} onChange={(e) => setField(e.target.value)} aria-label="Rule target field">
                {availableFields.map((candidate) => (
                  <option key={candidate} value={candidate}>
                    {candidate}
                  </option>
                ))}
              </select>
            ) : (
              <input
                value={field}
                onChange={(e) => setField(e.target.value)}
                placeholder="field"
                className="mono"
                style={{ width: 96 }}
                aria-label="Rule target field"
              />
            )}
            <input
              value={pattern}
              onChange={(e) => setPattern(e.target.value)}
              placeholder="*"
              className="mono"
              style={{ width: 120 }}
              aria-label="Rule target value pattern"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitAdd();
                } else if (e.key === 'Escape') {
                  setAdding(false);
                }
              }}
            />
            <button type="button" className="button small" disabled={!field.trim() || !pattern.trim()} onClick={commitAdd}>
              Add
            </button>
            <button type="button" className="button small ghost" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </span>
        ) : (
          <button
            type="button"
            className="button small ghost"
            onClick={() => {
              setField(availableFields.find((f) => !(f in (target ?? {}))) ?? availableFields[0] ?? '');
              setPattern('');
              setAdding(true);
            }}
          >
            <PlusIcon size={12} /> Target filter
          </button>
        ))}
    </div>
  );
}

function ActivateConfirmModal({
  open,
  before,
  after,
  initialReason,
  catalog,
  warnings,
  shadowedCount,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  open: boolean;
  before: string;
  after: string;
  initialReason: string;
  catalog: PolicyCatalogView | null;
  warnings: PolicyValidationResult['warnings'];
  shadowedCount: number;
  busy: boolean;
  error: string | null;
  onConfirm: (reason: string) => void;
  onClose: () => void;
}) {
  const [reason, setReason] = useState(initialReason);

  function submit(event: FormEvent) {
    event.preventDefault();
    const cleaned = reason.trim();
    if (!cleaned) return;
    onConfirm(cleaned);
  }

  return (
    <Modal
      open={open}
      wide
      title="Activate policy directly?"
      subtitle={
        catalog?.directActivationForced
          ? 'Direct activation is enabled for this environment (TRIMTAB_POLICY_DIRECT_ACTIVATE=on).'
          : 'Solo-admin mode: you are the only active admin, so this update takes effect immediately and is written to the audit log.'
      }
      onClose={busy ? () => undefined : onClose}
      footer={
        <>
          <button type="button" className="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="activate-policy-form" className="button primary" disabled={busy || !reason.trim()}>
            {busy ? 'Activating…' : 'Activate policy now'}
          </button>
        </>
      }
    >
      <form id="activate-policy-form" className="stack" onSubmit={submit}>
        {warnings.length > 0 && (
          <div className="callout warn">
            <strong>Warning:</strong>{' '}
            {warnings.map((w) => w.agentId).join(', ')} {warnings.length === 1 ? 'has' : 'have'} zero capabilities in this policy and will be denied all actions.
          </div>
        )}
        {shadowedCount > 0 && (
          <div className="callout warn">
            <strong>{shadowedCount} shadowed {shadowedCount === 1 ? 'rule' : 'rules'}:</strong> earlier rules already cover {shadowedCount === 1 ? 'it' : 'them'}.
          </div>
        )}

        <label className="field">
          <span>Reason for this policy activation</span>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Grant planner issue.close and adjust rate limit"
            required
            maxLength={2000}
            autoFocus
            disabled={busy}
          />
          <span className="field-help">Recorded permanently in the policy version history and append-only audit log.</span>
        </label>

        <PolicyDiff before={before} after={after} label="Changes to be activated" />

        {error && (
          <p className="error-note" role="alert">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}

/**
 * Structured in-app Policy Editor (Phase 7.6):
 * - Agent Capabilities Matrix across built-in + n8n action types with inline target-constraint editing
 * - Editable & reorderable Rules table with shadowed-rule detection, Tiers, and Fallback
 * - Structured Budgets (action rate limits & model cost), Circuit Breakers, and Trust Ramp forms
 * - Bidirectional Raw YAML & live Diff preview
 * - Solo-admin direct activation OR multi-admin four-eyes T3 proposal
 */
export function PolicyEditor({
  initialTab = 'capabilities',
  initialAgentId,
  propose,
  allowDirectActivate = true,
  onActivated,
  onProposed,
  onCancel,
}: PolicyEditorProps) {
  const activeRes = useResource('policy-active-source', async () => {
    const [newest] = await api.policyVersions();
    return newest ? api.policyVersion(newest.seq) : null;
  });
  const catalogRes = useResource('policy-catalog', api.policyCatalog);
  const agentsRes = useResource('agents', api.agents);

  const [tab, setTab] = useState<PolicyEditorTab>(initialTab);
  const [source, setSource] = useState<string | null>(null);
  const [draftOverride, setDraftOverride] = useState<{ draft: PolicyDraft | null; lastValidSource: string } | null>(null);
  const [summary, setSummary] = useState('');
  const [selectedAgent, setSelectedAgent] = useState<string>(initialAgentId ?? '');
  const [newAgentId, setNewAgentId] = useState('');
  const [newAgentError, setNewAgentError] = useState<string | null>(null);
  const [serverValidation, setServerValidation] = useState<PolicyValidationResult | null>(null);
  const [simLimit, setSimLimit] = useState(100);
  const [simulating, setSimulating] = useState(false);
  const [simulation, setSimulation] = useState<PolicySimulationResult | null>(null);
  const [simError, setSimError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState<'propose' | 'activate' | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const base = activeRes.data ?? null;
  const baseSource = base?.source ?? '';
  const text = source ?? baseSource;
  const catalog = catalogRes.data ?? null;
  const registeredAgents: Agent[] = useMemo(() => agentsRes.data ?? [], [agentsRes.data]);

  const localValidation = useMemo(() => (text ? validatePolicyDraft(text) : null), [text]);
  const baseDraft = useMemo(() => {
    if (!baseSource) return null;
    try {
      return parsePolicyDraft(baseSource);
    } catch {
      return null;
    }
  }, [baseSource]);
  const parsedDraft = draftOverride ? draftOverride.draft : baseDraft;
  const lastValidSource = draftOverride?.lastValidSource ?? baseSource;

  // Debounced server-side validation for SHA-256 version + ungranted managed role warnings.
  useEffect(() => {
    if (!text) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void api.validatePolicy(text).then(
        (res) => {
          if (!cancelled) setServerValidation(res);
        },
        () => {
          // Keep local validation feedback if transient request fails.
        },
      );
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [text]);

  const editableAgentIds = useMemo(() => {
    const ids = new Set<string>();
    for (const id of catalog?.managedRoleIds ?? []) ids.add(id);
    for (const agent of registeredAgents) {
      if (agent.id !== TRIMTAB_AGENT_ID) ids.add(agent.id);
    }
    for (const id of Object.keys(parsedDraft?.agents ?? {})) {
      if (id !== TRIMTAB_AGENT_ID) ids.add(id);
    }
    if (initialAgentId && initialAgentId !== TRIMTAB_AGENT_ID) ids.add(initialAgentId);
    const managedSet = new Set(catalog?.managedRoleIds ?? []);
    return [...ids].sort((a, b) => {
      const aManaged = managedSet.has(a);
      const bManaged = managedSet.has(b);
      if (aManaged !== bManaged) return aManaged ? -1 : 1;
      return a.localeCompare(b);
    });
  }, [catalog?.managedRoleIds, registeredAgents, parsedDraft?.agents, initialAgentId]);

  const effectiveSelectedAgent =
    selectedAgent && editableAgentIds.includes(selectedAgent) ? selectedAgent : (editableAgentIds[0] ?? '');

  const warnings = useMemo(() => {
    if (parsedDraft) {
      if (parsedDraft.agents === null) return [];
      return (catalog?.managedRoleIds ?? [])
        .filter((roleId) => !parsedDraft.agents?.[roleId] || parsedDraft.agents[roleId].may.length === 0)
        .map((roleId) => ({
          kind: 'ungranted_role' as const,
          agentId: roleId,
          message: `Managed role "${roleId}" has no capabilities in this policy.`,
        }));
    }
    return serverValidation?.warnings ?? [];
  }, [parsedDraft, catalog?.managedRoleIds, serverValidation]);

  if (activeRes.error) return <ErrorNote error={activeRes.error} />;
  if (activeRes.data === undefined) return <p className="muted">Loading active policy…</p>;
  if (base === null) return <p className="hint">No policy is active yet.</p>;

  const hasChanges = text !== base.source;
  const isValid = localValidation?.valid === true && (serverValidation === null || serverValidation.valid);
  const validationError = localValidation && !localValidation.valid ? localValidation.error : serverValidation && !serverValidation.valid ? serverValidation.error : null;
  const shadowedList = localValidation?.shadowedRules ?? serverValidation?.shadowedRules ?? [];
  const shadowedByIndex = new Map(shadowedList.map((entry) => [entry.index, entry]));

  const canDirectActivate = allowDirectActivate && Boolean(catalog?.directActivationAllowed);
  const actionTypes = catalog?.actionTypes ?? [];
  const targetFieldsMap = new Map(actionTypes.map((spec) => [spec.type, spec.targetFields]));
  const managedSet = new Set(catalog?.managedRoleIds ?? []);
  const agentDescMap = new Map(registeredAgents.map((a) => [a.id, a.description]));

  function applyDraft(updater: (current: PolicyDraft) => PolicyDraft) {
    if (!parsedDraft) return;
    const nextDraft = updater(parsedDraft);
    const nextSource = applyPolicyDraft(lastValidSource, nextDraft);
    let nextValid = lastValidSource;
    try {
      parsePolicyDraft(nextSource);
      nextValid = nextSource;
    } catch {
      // Keep the last valid YAML as anchor while the user finishes editing a temporarily empty field.
    }
    setDraftOverride({ draft: nextDraft, lastValidSource: nextValid });
    setSource(nextSource);
    setSubmitError(null);
  }

  function handleRawYamlChange(nextYaml: string) {
    setSource(nextYaml);
    setSubmitError(null);
    try {
      const parsed = parsePolicyDraft(nextYaml);
      setDraftOverride({ draft: parsed, lastValidSource: nextYaml });
    } catch {
      setDraftOverride({ draft: null, lastValidSource });
    }
  }

  function resetEdits() {
    setSource(null);
    setDraftOverride(null);
    setSubmitError(null);
  }

  function toggleRestrictAgents(restricted: boolean) {
    applyDraft((draft) => {
      if (!restricted) return { ...draft, agents: null };
      const nextAgents: Record<string, AgentGrant> = {
        [TRIMTAB_AGENT_ID]: {
          may: [
            { match: '**.undo', target: {} },
            { match: 'policy.change', target: {} },
          ],
        },
      };
      for (const id of editableAgentIds) {
        nextAgents[id] = { may: [] };
      }
      return { ...draft, agents: nextAgents };
    });
  }

  function addCustomAgent() {
    const clean = newAgentId.trim();
    if (!clean) return;
    if (!isAgentId(clean) || clean === TRIMTAB_AGENT_ID) {
      setNewAgentError('Use lowercase letters, digits, ".", "_" or "-" (not "trimtab").');
      return;
    }
    setNewAgentError(null);
    applyDraft((draft) => ({
      ...draft,
      agents: {
        ...(draft.agents ?? {}),
        [clean]: draft.agents?.[clean] ?? { may: [] },
      },
    }));
    setSelectedAgent(clean);
    setNewAgentId('');
  }

  async function handlePropose(event: FormEvent) {
    event.preventDefault();
    if (!isValid || !hasChanges || !summary.trim()) return;
    setBusy('propose');
    setSubmitError(null);
    try {
      const proposeFn = propose ?? api.proposePolicyChange;
      const action = await proposeFn(text, summary.trim());
      if (onProposed) {
        onProposed(action);
      } else {
        window.location.hash = `#/cases/${action.caseId}`;
      }
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
      setBusy(null);
    }
  }

  async function handleDirectActivate(reason: string) {
    if (!base) return;
    setBusy('activate');
    setSubmitError(null);
    try {
      const version = await api.activatePolicy(text, base.seq, reason);
      setConfirmOpen(false);
      setBusy(null);
      onActivated?.(version);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
      setBusy(null);
    }
  }

  return (
    <div className="policy-editor stack">
      <div className="row-between">
        <div>
          <h2>Edit policy</h2>
          <p className="muted small">
            Based on version {base.seq} <code className="policy-version">{base.version}</code>
            {catalog && (
              <>
                {' · '}
                {canDirectActivate
                  ? catalog.directActivationForced
                    ? 'Direct activation enabled'
                    : 'Solo-admin mode (direct activation available)'
                  : `Four-eyes mode (${catalog.activeAdminCount} active admins)`}
              </>
            )}
          </p>
        </div>
        {hasChanges && (
          <button type="button" className="button small ghost" disabled={busy !== null} onClick={resetEdits}>
            Discard changes
          </button>
        )}
      </div>

      <Tabs
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'capabilities', label: 'Capabilities', count: parsedDraft?.agents ? editableAgentIds.length : undefined },
          { id: 'rules', label: 'Rules & Tiers', count: parsedDraft?.rules.length },
          {
            id: 'budgets',
            label: 'Budgets & Breakers',
            count: parsedDraft ? parsedDraft.budgets.length + parsedDraft.costBudgets.length + parsedDraft.breakers.length + parsedDraft.trustRamp.length : undefined,
          },
          { id: 'yaml', label: 'Raw YAML & Diff' },
        ]}
      />

      {!parsedDraft && tab !== 'yaml' && (
        <div className="callout warn">
          <div className="row-between">
            <span>
              <strong>Invalid YAML in Raw YAML tab.</strong> Fix the YAML error or switch to Raw YAML &amp; Diff to inspect it.
            </span>
            <button type="button" className="button small" onClick={() => setTab('yaml')}>
              Open Raw YAML
            </button>
          </div>
        </div>
      )}

      {tab === 'capabilities' && parsedDraft && (
        <div className="stack">
          <div className="card card-pad">
            <Switch
              checked={parsedDraft.agents !== null}
              onChange={toggleRestrictAgents}
              disabled={busy !== null}
              label="Restrict capabilities per agent"
              description={
                parsedDraft.agents !== null
                  ? 'Each agent may propose only the action types and target scopes listed below. Unlisted agents are denied everything.'
                  : 'Unrestricted: every registered agent may propose every action type (still subject to rules, tiers, and budgets).'
              }
            />
          </div>

          {parsedDraft.agents === null ? (
            <p className="hint">
              Capability restrictions are currently turned off (`agents` is omitted). Enable the switch above to grant specific capabilities per role.
            </p>
          ) : (
            <div className="policy-cap-grid">
              <div className="card policy-agent-list">
                <div className="policy-agent-list-head">
                  <strong>Agents ({editableAgentIds.length})</strong>
                </div>
                <div className="policy-agent-items">
                  {editableAgentIds.map((id) => {
                    const grant = parsedDraft.agents?.[id];
                    const count = grant?.may.length ?? 0;
                    const missing = managedSet.has(id) && count === 0;
                    const active = id === effectiveSelectedAgent;
                    return (
                      <button
                        key={id}
                        type="button"
                        className={active ? 'policy-agent-row active' : 'policy-agent-row'}
                        onClick={() => setSelectedAgent(id)}
                      >
                        <div className="row-between" style={{ width: '100%', gap: 6 }}>
                          <span className="row" style={{ gap: 6 }}>
                            <code>{id}</code>
                            <StatusPill tone={managedSet.has(id) ? 'info' : 'simulated'} label={managedSet.has(id) ? 'Managed' : 'External'} />
                          </span>
                          <span className={missing ? 'badge pill-warning' : 'badge'}>
                            {count} {count === 1 ? 'grant' : 'grants'}
                          </span>
                        </div>
                        {grant && grant.may.length > 0 ? (
                          <div className="chips" style={{ marginTop: 4 }}>
                            {grant.may.slice(0, 3).map((cap) => (
                              <code key={capabilityChipLabel(cap)} className="chip">
                                {capabilityChipLabel(cap)}
                              </code>
                            ))}
                            {grant.may.length > 3 && <span className="muted small">+{grant.may.length - 3} more</span>}
                          </div>
                        ) : (
                          <p className={missing ? 'small' : 'muted small'} style={{ marginTop: 3, color: missing ? 'var(--warn)' : undefined }}>
                            {missing ? 'No capabilities — role will be denied all actions' : 'No capabilities granted'}
                          </p>
                        )}
                      </button>
                    );
                  })}

                  <div className="policy-agent-row locked">
                    <div className="row-between" style={{ width: '100%', gap: 6 }}>
                      <span className="row" style={{ gap: 6 }}>
                        <code>{TRIMTAB_AGENT_ID}</code>
                        <span className="badge">locked</span>
                      </span>
                      <span className="badge">{parsedDraft.agents[TRIMTAB_AGENT_ID]?.may.length ?? 0} grants</span>
                    </div>
                    <p className="muted small" style={{ marginTop: 3 }}>
                      Protected system agent for undo and policy change proposals:{' '}
                      {(parsedDraft.agents[TRIMTAB_AGENT_ID]?.may ?? []).map((cap) => cap.match).join(', ') || 'none'}
                    </p>
                  </div>
                </div>

                <div className="policy-agent-add">
                  <div className="row" style={{ gap: 6 }}>
                    <input
                      value={newAgentId}
                      onChange={(e) => {
                        setNewAgentId(e.target.value);
                        if (newAgentError) setNewAgentError(null);
                      }}
                      placeholder="Add agent ID…"
                      className="mono"
                      style={{ flex: 1, minWidth: 0 }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          addCustomAgent();
                        }
                      }}
                    />
                    <button type="button" className="button small" disabled={!newAgentId.trim()} onClick={addCustomAgent}>
                      Add
                    </button>
                  </div>
                  {newAgentError && <p className="error-text small">{newAgentError}</p>}
                </div>
              </div>

              <div className="policy-cap-detail">
                {effectiveSelectedAgent ? (
                  <div className="stack">
                    <div className="card card-pad">
                      <div className="row-between">
                        <div>
                          <div className="row" style={{ gap: 8 }}>
                            <h3>
                              <code>{effectiveSelectedAgent}</code>
                            </h3>
                            <StatusPill
                              tone={managedSet.has(effectiveSelectedAgent) ? 'info' : 'simulated'}
                              label={managedSet.has(effectiveSelectedAgent) ? 'Managed role' : 'External agent'}
                            />
                          </div>
                          {agentDescMap.get(effectiveSelectedAgent) && (
                            <p className="muted small" style={{ marginTop: 4 }}>
                              {agentDescMap.get(effectiveSelectedAgent)}
                            </p>
                          )}
                        </div>
                        {(parsedDraft.agents[effectiveSelectedAgent]?.may.length ?? 0) > 0 && (
                          <button
                            type="button"
                            className="button small ghost"
                            disabled={busy !== null}
                            onClick={() =>
                              applyDraft((draft) => ({
                                ...draft,
                                agents: {
                                  ...(draft.agents ?? {}),
                                  [effectiveSelectedAgent]: { may: [] },
                                },
                              }))
                            }
                          >
                            Clear grants
                          </button>
                        )}
                      </div>
                    </div>

                    <AgentCapabilityEditor
                      agentId={effectiveSelectedAgent}
                      grant={parsedDraft.agents[effectiveSelectedAgent] ?? { may: [] }}
                      actionTypes={actionTypes}
                      disabled={busy !== null}
                      onChange={(nextGrant) =>
                        applyDraft((draft) => ({
                          ...draft,
                          agents: {
                            ...(draft.agents ?? {}),
                            [effectiveSelectedAgent]: nextGrant,
                          },
                        }))
                      }
                    />
                  </div>
                ) : (
                  <p className="hint">Select or add an agent to configure its capabilities.</p>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'rules' && parsedDraft && (
        <div className="stack">
          <div className="card card-pad stack">
            <h3>Policy identity, tier defaults &amp; fallback</h3>
            <label className="field">
              <span>Description</span>
              <textarea
                rows={2}
                value={parsedDraft.description}
                disabled={busy !== null}
                onChange={(e) => applyDraft((draft) => ({ ...draft, description: e.target.value }))}
                placeholder="Summarize what this policy governs"
              />
            </label>

            <div className="policy-tier-grid">
              {RISK_TIERS.map((tier: RiskTier) => (
                <label key={tier} className="field">
                  <span className="row" style={{ gap: 6 }}>
                    <TierBadge tier={tier} /> default
                  </span>
                  <select
                    value={parsedDraft.tiers[tier]}
                    disabled={busy !== null}
                    onChange={(e) =>
                      applyDraft((draft) => ({
                        ...draft,
                        tiers: { ...draft.tiers, [tier]: e.target.value as Decision },
                      }))
                    }
                  >
                    {DECISIONS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>

            <div className="field-row">
              <label className="field field-narrow">
                <span>Fallback tier</span>
                <select
                  value={parsedDraft.fallback.tier}
                  disabled={busy !== null}
                  onChange={(e) =>
                    applyDraft((draft) => ({
                      ...draft,
                      fallback: { ...draft.fallback, tier: e.target.value as RiskTier },
                    }))
                  }
                >
                  {RISK_TIERS.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field field-wide">
                <span>Fallback reason (when no rule matches)</span>
                <input
                  value={parsedDraft.fallback.reason}
                  disabled={busy !== null}
                  onChange={(e) =>
                    applyDraft((draft) => ({
                      ...draft,
                      fallback: { ...draft.fallback, reason: e.target.value },
                    }))
                  }
                />
              </label>
            </div>
          </div>

          <div className="section-head">
            <div>
              <h3>Rules ({parsedDraft.rules.length})</h3>
              <p className="muted small">Evaluated top to bottom; the first matching rule wins. Use ↑ / ↓ to change priority.</p>
            </div>
            <button
              type="button"
              className="button small primary"
              disabled={busy !== null}
              onClick={() =>
                applyDraft((draft) => ({
                  ...draft,
                  rules: [
                    { match: 'mail.send', tier: 'T2', reason: 'Describe why this rule applies.' },
                    ...draft.rules,
                  ],
                }))
              }
            >
              <PlusIcon size={13} /> Add rule
            </button>
          </div>

          <datalist id="policy-action-patterns">
            {COMMON_RULE_PATTERNS.map((pattern) => (
              <option key={pattern} value={pattern} />
            ))}
            {actionTypes.map((spec) => (
              <option key={spec.type} value={spec.type} />
            ))}
          </datalist>

          <datalist id="policy-agent-ids">
            {editableAgentIds.map((id) => (
              <option key={id} value={id} />
            ))}
          </datalist>

          {parsedDraft.rules.length === 0 ? (
            <p className="hint">No explicit rules yet. Everything falls back to {parsedDraft.fallback.tier}.</p>
          ) : (
            <div className="stack-sm">
              {parsedDraft.rules.map((rule, index) => {
                const shadowed = shadowedByIndex.get(index);
                const updateRule = (patch: Partial<PolicyRule>) =>
                  applyDraft((draft) => ({
                    ...draft,
                    rules: draft.rules.map((r, i) => (i === index ? { ...r, ...patch } : r)),
                  }));
                const moveRule = (delta: -1 | 1) =>
                  applyDraft((draft) => {
                    const target = index + delta;
                    if (target < 0 || target >= draft.rules.length) return draft;
                    const next = [...draft.rules];
                    const [moved] = next.splice(index, 1);
                    if (!moved) return draft;
                    next.splice(target, 0, moved);
                    return { ...draft, rules: next };
                  });
                const removeRule = () =>
                  applyDraft((draft) => ({
                    ...draft,
                    rules: draft.rules.filter((_, i) => i !== index),
                  }));

                const ruleFields = targetFieldsMap.get(rule.match) ?? [];

                return (
                  <div key={index} className={shadowed ? 'card policy-rule-card shadowed' : 'card policy-rule-card'}>
                    <div className="row-between">
                      <div className="row" style={{ gap: 8 }}>
                        <span className="badge mono">#{index + 1}</span>
                        <TierBadge tier={rule.tier} />
                        {rule.decision && <span className="badge pill-info">override: {rule.decision}</span>}
                        {shadowed && (
                          <span className="badge pill-warning" title={`Earlier rule "${shadowed.by}" already matches everything this rule matches`}>
                            Shadowed by {shadowed.by}
                          </span>
                        )}
                      </div>
                      <div className="row" style={{ gap: 4 }}>
                        <button
                          type="button"
                          className="button small ghost"
                          disabled={busy !== null || index === 0}
                          onClick={() => moveRule(-1)}
                          aria-label={`Move rule ${index + 1} up`}
                          title="Move up"
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="button small ghost"
                          disabled={busy !== null || index === parsedDraft.rules.length - 1}
                          onClick={() => moveRule(1)}
                          aria-label={`Move rule ${index + 1} down`}
                          title="Move down"
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className="button small ghost"
                          disabled={busy !== null}
                          onClick={removeRule}
                          aria-label={`Delete rule ${index + 1}`}
                          title="Delete rule"
                        >
                          <TrashIcon size={14} />
                        </button>
                      </div>
                    </div>

                    <div className="policy-rule-fields">
                      <label className="field">
                        <span>Action pattern</span>
                        <input
                          value={rule.match}
                          list="policy-action-patterns"
                          className="mono"
                          disabled={busy !== null}
                          onChange={(e) => updateRule({ match: e.target.value })}
                        />
                      </label>
                      <label className="field">
                        <span>Agent (optional)</span>
                        <input
                          value={rule.agent ?? ''}
                          list="policy-agent-ids"
                          placeholder="any agent"
                          className="mono"
                          disabled={busy !== null}
                          onChange={(e) => {
                            const val = e.target.value.trim();
                            updateRule({ agent: val || undefined });
                          }}
                        />
                      </label>
                      <label className="field">
                        <span>Tier</span>
                        <select
                          value={rule.tier}
                          disabled={busy !== null}
                          onChange={(e) => updateRule({ tier: e.target.value as RiskTier })}
                        >
                          {RISK_TIERS.map((t) => (
                            <option key={t} value={t}>
                              {t}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field">
                        <span>Decision override</span>
                        <select
                          value={rule.decision ?? ''}
                          disabled={busy !== null}
                          onChange={(e) => updateRule({ decision: (e.target.value || undefined) as Decision | undefined })}
                        >
                          <option value="">Use tier default ({parsedDraft.tiers[rule.tier]})</option>
                          {DECISIONS.map((d) => (
                            <option key={d} value={d}>
                              {d}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <label className="field">
                      <span>Reason</span>
                      <input
                        value={rule.reason}
                        disabled={busy !== null}
                        onChange={(e) => updateRule({ reason: e.target.value })}
                        placeholder="Why this rule applies"
                      />
                    </label>

                    <RuleTargetEditor
                      target={rule.target}
                      availableFields={ruleFields}
                      disabled={busy !== null}
                      onChange={(nextTarget) => updateRule({ target: nextTarget })}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === 'budgets' && parsedDraft && (
        <div className="stack">
          <section className="card card-pad stack">
            <div className="row-between">
              <div>
                <h3>Action rate limits</h3>
                <p className="muted small">Per agent. Beyond a limit, actions queue for human approval or are denied.</p>
              </div>
              <button
                type="button"
                className="button small"
                disabled={busy !== null}
                onClick={() =>
                  applyDraft((draft) => ({
                    ...draft,
                    budgets: [...draft.budgets, { match: '**', max: 50, per: 'hour', onExceed: 'queue', reason: 'Prevent tight loops.' }],
                  }))
                }
              >
                <PlusIcon size={13} /> Add rate limit
              </button>
            </div>
            {parsedDraft.budgets.length === 0 ? (
              <p className="muted small">No action rate limits configured.</p>
            ) : (
              <div className="stack-sm">
                {parsedDraft.budgets.map((budget, index) => {
                  const updateBudget = (patch: Partial<Budget>) =>
                    applyDraft((draft) => ({
                      ...draft,
                      budgets: draft.budgets.map((b, i) => (i === index ? { ...b, ...patch } : b)),
                    }));
                  return (
                    <div key={index} className="policy-subcard stack-sm">
                      <div className="policy-rule-fields">
                        <label className="field">
                          <span>Action pattern</span>
                          <input
                            value={budget.match}
                            list="policy-action-patterns"
                            className="mono"
                            disabled={busy !== null}
                            onChange={(e) => updateBudget({ match: e.target.value })}
                          />
                        </label>
                        <label className="field">
                          <span>Max actions</span>
                          <input
                            type="number"
                            min={0}
                            step={1}
                            value={budget.max}
                            disabled={busy !== null}
                            onChange={(e) => updateBudget({ max: Math.max(0, Math.floor(Number(e.target.value) || 0)) })}
                          />
                        </label>
                        <label className="field">
                          <span>Period</span>
                          <select
                            value={budget.per}
                            disabled={busy !== null}
                            onChange={(e) => updateBudget({ per: e.target.value as BudgetPeriod })}
                          >
                            {BUDGET_PERIODS.map((p) => (
                              <option key={p} value={p}>
                                per {p}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="field">
                          <span>On exceed</span>
                          <select
                            value={budget.onExceed}
                            disabled={busy !== null}
                            onChange={(e) => updateBudget({ onExceed: e.target.value as 'queue' | 'deny' })}
                          >
                            <option value="queue">queue for human</option>
                            <option value="deny">deny</option>
                          </select>
                        </label>
                      </div>
                      <div className="row" style={{ alignItems: 'flex-end' }}>
                        <label className="field" style={{ flex: 1 }}>
                          <span>Reason</span>
                          <input
                            value={budget.reason}
                            disabled={busy !== null}
                            onChange={(e) => updateBudget({ reason: e.target.value })}
                          />
                        </label>
                        <button
                          type="button"
                          className="button small ghost"
                          disabled={busy !== null}
                          aria-label="Remove rate limit"
                          onClick={() =>
                            applyDraft((draft) => ({ ...draft, budgets: draft.budgets.filter((_, i) => i !== index) }))
                          }
                        >
                          <TrashIcon size={14} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="card card-pad stack">
            <div className="row-between">
              <div>
                <h3>Model cost budgets (USD)</h3>
                <p className="muted small">Hard spending caps per run, hour, or day per agent.</p>
              </div>
              <button
                type="button"
                className="button small"
                disabled={busy !== null}
                onClick={() =>
                  applyDraft((draft) => ({
                    ...draft,
                    costBudgets: [...draft.costBudgets, { usd: 5, per: 'run', reason: 'Cap single-run model spend.' }],
                  }))
                }
              >
                <PlusIcon size={13} /> Add cost budget
              </button>
            </div>
            {parsedDraft.costBudgets.length === 0 ? (
              <p className="muted small">No model cost budgets configured.</p>
            ) : (
              <div className="stack-sm">
                {parsedDraft.costBudgets.map((budget, index) => {
                  const updateCost = (patch: Partial<CostBudget>) =>
                    applyDraft((draft) => ({
                      ...draft,
                      costBudgets: draft.costBudgets.map((b, i) => (i === index ? { ...b, ...patch } : b)),
                    }));
                  return (
                    <div key={index} className="policy-subcard stack-sm">
                      <div className="field-row">
                        <label className="field field-narrow">
                          <span>Max USD</span>
                          <input
                            type="number"
                            min={0.01}
                            step="any"
                            value={budget.usd}
                            disabled={busy !== null}
                            onChange={(e) => updateCost({ usd: Number(e.target.value) || 0.01 })}
                          />
                        </label>
                        <label className="field field-narrow">
                          <span>Period</span>
                          <select
                            value={budget.per}
                            disabled={busy !== null}
                            onChange={(e) => updateCost({ per: e.target.value as CostPeriod })}
                          >
                            {COST_PERIODS.map((p) => (
                              <option key={p} value={p}>
                                per {p}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="field field-wide">
                          <span>Reason</span>
                          <input
                            value={budget.reason}
                            disabled={busy !== null}
                            onChange={(e) => updateCost({ reason: e.target.value })}
                          />
                        </label>
                        <button
                          type="button"
                          className="button small ghost"
                          style={{ alignSelf: 'flex-end' }}
                          disabled={busy !== null}
                          aria-label="Remove cost budget"
                          onClick={() =>
                            applyDraft((draft) => ({
                              ...draft,
                              costBudgets: draft.costBudgets.filter((_, i) => i !== index),
                            }))
                          }
                        >
                          <TrashIcon size={14} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="card card-pad stack">
            <div className="row-between">
              <div>
                <h3>Circuit breakers</h3>
                <p className="muted small">Automatically pause the agent, pipeline, or whole system and open an incident when behavior looks abnormal.</p>
              </div>
              <button
                type="button"
                className="button small"
                disabled={busy !== null}
                onClick={() =>
                  applyDraft((draft) => ({
                    ...draft,
                    breakers: [
                      ...draft.breakers,
                      {
                        name: `breaker-${draft.breakers.length + 1}`,
                        when: 'failures',
                        match: '**',
                        count: 3,
                        pause: 'agent',
                        reason: 'Repeated execution failures.',
                      },
                    ],
                  }))
                }
              >
                <PlusIcon size={13} /> Add circuit breaker
              </button>
            </div>
            {parsedDraft.breakers.length === 0 ? (
              <p className="muted small">No circuit breakers configured.</p>
            ) : (
              <div className="stack-sm">
                {parsedDraft.breakers.map((breaker, index) => {
                  const replaceBreaker = (nextBreaker: Breaker) =>
                    applyDraft((draft) => ({
                      ...draft,
                      breakers: draft.breakers.map((b, i) => (i === index ? nextBreaker : b)),
                    }));
                  const switchWhen = (nextWhen: BreakerCondition) => {
                    const baseFields = { name: breaker.name, pause: breaker.pause, reason: breaker.reason };
                    switch (nextWhen) {
                      case 'repeat':
                        replaceBreaker({ ...baseFields, when: 'repeat', match: '**', count: 3, minutes: 30 });
                        break;
                      case 'rejections':
                        replaceBreaker({ ...baseFields, when: 'rejections', match: '**', count: 3, of: 5 });
                        break;
                      case 'failures':
                        replaceBreaker({ ...baseFields, when: 'failures', match: '**', count: 3 });
                        break;
                      case 'cost':
                        replaceBreaker({ ...baseFields, when: 'cost', usd: 5, minutes: 60 });
                        break;
                    }
                  };

                  return (
                    <div key={index} className="policy-subcard stack-sm">
                      <div className="policy-rule-fields">
                        <label className="field">
                          <span>Name</span>
                          <input
                            value={breaker.name}
                            className="mono"
                            disabled={busy !== null}
                            onChange={(e) => replaceBreaker({ ...breaker, name: e.target.value })}
                          />
                        </label>
                        <label className="field">
                          <span>Condition</span>
                          <select
                            value={breaker.when}
                            disabled={busy !== null}
                            onChange={(e) => switchWhen(e.target.value as BreakerCondition)}
                          >
                            {BREAKER_CONDITIONS.map((cond) => (
                              <option key={cond} value={cond}>
                                {cond}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="field">
                          <span>Pause scope</span>
                          <select
                            value={breaker.pause}
                            disabled={busy !== null}
                            onChange={(e) => replaceBreaker({ ...breaker, pause: e.target.value as BreakerScope })}
                          >
                            {BREAKER_SCOPES.map((scope) => (
                              <option key={scope} value={scope}>
                                {scope}
                              </option>
                            ))}
                          </select>
                        </label>
                        {breaker.when !== 'cost' && (
                          <label className="field">
                            <span>Action pattern</span>
                            <input
                              value={breaker.match}
                              list="policy-action-patterns"
                              className="mono"
                              disabled={busy !== null}
                              onChange={(e) => replaceBreaker({ ...breaker, match: e.target.value })}
                            />
                          </label>
                        )}
                      </div>

                      <div className="field-row">
                        {breaker.when === 'repeat' && (
                          <>
                            <label className="field">
                              <span>Count</span>
                              <input
                                type="number"
                                min={1}
                                value={breaker.count}
                                disabled={busy !== null}
                                onChange={(e) => replaceBreaker({ ...breaker, count: Math.max(1, Math.floor(Number(e.target.value) || 1)) })}
                              />
                            </label>
                            <label className="field">
                              <span>Within (minutes)</span>
                              <input
                                type="number"
                                min={1}
                                value={breaker.minutes}
                                disabled={busy !== null}
                                onChange={(e) => replaceBreaker({ ...breaker, minutes: Math.max(1, Math.floor(Number(e.target.value) || 1)) })}
                              />
                            </label>
                          </>
                        )}
                        {breaker.when === 'rejections' && (
                          <>
                            <label className="field">
                              <span>Rejections</span>
                              <input
                                type="number"
                                min={1}
                                value={breaker.count}
                                disabled={busy !== null}
                                onChange={(e) => replaceBreaker({ ...breaker, count: Math.max(1, Math.floor(Number(e.target.value) || 1)) })}
                              />
                            </label>
                            <label className="field">
                              <span>Out of last</span>
                              <input
                                type="number"
                                min={breaker.count}
                                value={breaker.of}
                                disabled={busy !== null}
                                onChange={(e) => replaceBreaker({ ...breaker, of: Math.max(1, Math.floor(Number(e.target.value) || 1)) })}
                              />
                            </label>
                          </>
                        )}
                        {breaker.when === 'failures' && (
                          <label className="field">
                            <span>Consecutive failures</span>
                            <input
                              type="number"
                              min={1}
                              value={breaker.count}
                              disabled={busy !== null}
                              onChange={(e) => replaceBreaker({ ...breaker, count: Math.max(1, Math.floor(Number(e.target.value) || 1)) })}
                            />
                          </label>
                        )}
                        {breaker.when === 'cost' && (
                          <>
                            <label className="field">
                              <span>Spend above (USD)</span>
                              <input
                                type="number"
                                min={0.01}
                                step="any"
                                value={breaker.usd}
                                disabled={busy !== null}
                                onChange={(e) => replaceBreaker({ ...breaker, usd: Number(e.target.value) || 0.01 })}
                              />
                            </label>
                            <label className="field">
                              <span>Within (minutes)</span>
                              <input
                                type="number"
                                min={1}
                                value={breaker.minutes}
                                disabled={busy !== null}
                                onChange={(e) => replaceBreaker({ ...breaker, minutes: Math.max(1, Math.floor(Number(e.target.value) || 1)) })}
                              />
                            </label>
                          </>
                        )}
                      </div>

                      <div className="row" style={{ alignItems: 'flex-end' }}>
                        <label className="field" style={{ flex: 1 }}>
                          <span>Reason</span>
                          <input
                            value={breaker.reason}
                            disabled={busy !== null}
                            onChange={(e) => replaceBreaker({ ...breaker, reason: e.target.value })}
                          />
                        </label>
                        <button
                          type="button"
                          className="button small ghost"
                          disabled={busy !== null}
                          aria-label={`Remove breaker ${breaker.name}`}
                          onClick={() =>
                            applyDraft((draft) => ({ ...draft, breakers: draft.breakers.filter((_, i) => i !== index) }))
                          }
                        >
                          <TrashIcon size={14} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="card card-pad stack">
            <div className="row-between">
              <div>
                <h3>Trust ramp</h3>
                <p className="muted small">Propose auto-allowing an agent's action type once a person approves it unchanged N times in a row.</p>
              </div>
              <button
                type="button"
                className="button small"
                disabled={busy !== null}
                onClick={() =>
                  applyDraft((draft) => ({
                    ...draft,
                    trustRamp: [...draft.trustRamp, { match: 'ticket.comment', after: 10, reason: 'Proven reliable over repeated approvals.' }],
                  }))
                }
              >
                <PlusIcon size={13} /> Add trust-ramp entry
              </button>
            </div>
            {parsedDraft.trustRamp.length === 0 ? (
              <p className="muted small">No trust-ramp entries configured.</p>
            ) : (
              <div className="stack-sm">
                {parsedDraft.trustRamp.map((ramp, index) => {
                  const updateRamp = (patch: Partial<TrustRamp>) =>
                    applyDraft((draft) => ({
                      ...draft,
                      trustRamp: draft.trustRamp.map((r, i) => (i === index ? { ...r, ...patch } : r)),
                    }));
                  return (
                    <div key={index} className="policy-subcard">
                      <div className="field-row">
                        <label className="field">
                          <span>Action pattern</span>
                          <input
                            value={ramp.match}
                            list="policy-action-patterns"
                            className="mono"
                            disabled={busy !== null}
                            onChange={(e) => updateRamp({ match: e.target.value })}
                          />
                        </label>
                        <label className="field field-narrow">
                          <span>Clean approvals</span>
                          <input
                            type="number"
                            min={2}
                            value={ramp.after}
                            disabled={busy !== null}
                            onChange={(e) => updateRamp({ after: Math.max(2, Math.floor(Number(e.target.value) || 2)) })}
                          />
                        </label>
                        <label className="field field-wide">
                          <span>Reason</span>
                          <input
                            value={ramp.reason}
                            disabled={busy !== null}
                            onChange={(e) => updateRamp({ reason: e.target.value })}
                          />
                        </label>
                        <button
                          type="button"
                          className="button small ghost"
                          style={{ alignSelf: 'flex-end' }}
                          disabled={busy !== null}
                          aria-label={`Remove trust ramp ${ramp.match}`}
                          onClick={() =>
                            applyDraft((draft) => ({ ...draft, trustRamp: draft.trustRamp.filter((_, i) => i !== index) }))
                          }
                        >
                          <TrashIcon size={14} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {tab === 'yaml' && (
        <div className="stack">
          <div className="card card-pad stack">
            <div className="row-between">
              <span className="field-label">Policy YAML source</span>
              {hasChanges && (
                <button type="button" className="button small" disabled={busy !== null} onClick={resetEdits}>
                  Reset to active YAML
                </button>
              )}
            </div>
            <textarea
              id="policy-source"
              className="code-text"
              rows={20}
              wrap="off"
              spellCheck={false}
              value={text}
              onChange={(event) => handleRawYamlChange(event.target.value)}
              disabled={busy !== null}
            />
          </div>
          <PolicyDiff before={base.source} after={text} label={`Compared with version ${base.seq}`} />
        </div>
      )}

      {tab !== 'yaml' && hasChanges && (
        <Disclosure title="Preview YAML diff against active version">
          <PolicyDiff before={base.source} after={text} label={`Compared with version ${base.seq}`} />
        </Disclosure>
      )}

      {validationError && (
        <div className="error-note" role="alert">
          <strong>Invalid policy:</strong> {validationError}
        </div>
      )}

      {isValid && warnings.length > 0 && (
        <div className="callout warn">
          <strong>Ungranted managed {warnings.length === 1 ? 'role' : 'roles'}:</strong>{' '}
          {warnings.map((w, i) => (
            <span key={w.agentId}>
              {i > 0 && ', '}
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  setTab('capabilities');
                  setSelectedAgent(w.agentId);
                }}
              >
                <code>{w.agentId}</code>
              </button>
            </span>
          ))}{' '}
          — {warnings.length === 1 ? 'has' : 'have'} no granted capabilities in this candidate policy.
        </div>
      )}

      {isValid && shadowedList.length > 0 && (
        <div className="callout warn">
          <strong>{shadowedList.length} shadowed {shadowedList.length === 1 ? 'rule' : 'rules'}</strong> detected in the Rules tab.
        </div>
      )}

      {isValid && (
        <div className="card card-pad stack-sm">
          <div className="row-between" style={{ gap: 12, flexWrap: 'wrap' }}>
            <div>
              <strong>Dry-run replay simulator</strong>
              <p className="muted small">
                Test this draft policy against recent historical actions without changing anything in Trimtab.
              </p>
            </div>
            <div className="row" style={{ gap: 8 }}>
              <select
                aria-label="Number of historical actions to simulate"
                value={simLimit}
                disabled={simulating}
                onChange={(e) => setSimLimit(Number(e.target.value))}
              >
                <option value={50}>Last 50 actions</option>
                <option value={100}>Last 100 actions</option>
                <option value={250}>Last 250 actions</option>
                <option value={500}>Last 500 actions</option>
              </select>
              <button
                type="button"
                className="button small"
                disabled={simulating || busy !== null}
                onClick={() => {
                  setSimulating(true);
                  setSimError(null);
                  void api
                    .simulatePolicy(text, simLimit)
                    .then((res) => setSimulation(res))
                    .catch((err) => setSimError(err instanceof Error ? err.message : String(err)))
                    .finally(() => setSimulating(false));
                }}
              >
                {simulating ? 'Simulating…' : 'Simulate impact'}
              </button>
            </div>
          </div>

          {simError && (
            <p className="error-note" role="alert">
              {simError}
            </p>
          )}

          {simulation && (
            <div className="stack-sm" style={{ paddingTop: 6, borderTop: '1px solid var(--border)' }}>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <span className="badge">Replayed: {simulation.replayedCount}</span>
                <span className="badge">Unchanged: {simulation.unchangedCount}</span>
                <StatusPill tone={simulation.stricterCount > 0 ? 'warning' : 'info'} label={`Stricter: ${simulation.stricterCount}`} />
                <StatusPill tone={simulation.looserCount > 0 ? 'connected' : 'info'} label={`Looser: ${simulation.looserCount}`} />
                {simulation.newlyDenied > 0 && <StatusPill tone="error" label={`Newly denied: ${simulation.newlyDenied}`} />}
                {simulation.newlyQueued > 0 && <StatusPill tone="warning" label={`Newly queued: ${simulation.newlyQueued}`} />}
                {simulation.newlyAllowed > 0 && <StatusPill tone="connected" label={`Newly allowed: ${simulation.newlyAllowed}`} />}
              </div>

              {simulation.changed.length === 0 ? (
                <p className="muted small">No historical decisions would change under this draft policy.</p>
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Action</th>
                        <th>Agent</th>
                        <th>Current</th>
                        <th>Draft</th>
                        <th>Impact</th>
                      </tr>
                    </thead>
                    <tbody>
                      {simulation.changed.slice(0, 25).map((item) => (
                        <tr key={item.actionId}>
                          <td>
                            <a href={`#/cases/${item.caseId}`}>
                              <code>{item.type}</code>
                            </a>
                          </td>
                          <td>
                            <code>{item.agentId}</code>
                          </td>
                          <td className="nowrap">
                            <TierBadge tier={item.current.tier} /> {item.current.decision}
                          </td>
                          <td className="nowrap">
                            <TierBadge tier={item.candidate.tier} /> {item.candidate.decision}
                          </td>
                          <td>
                            <StatusPill tone={item.change === 'stricter' ? 'warning' : 'connected'} label={item.change} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <form className="card card-pad stack" onSubmit={handlePropose}>
        <label className="field">
          <span>What changes and why</span>
          <input
            id="policy-summary"
            value={summary}
            onChange={(event) => setSummary(event.target.value)}
            placeholder={
              canDirectActivate
                ? 'Describe the policy change (required to propose; pre-fills direct activation reason)'
                : 'Describe the change for the approver reviewing this T3 proposal'
            }
            maxLength={2000}
            disabled={busy !== null}
          />
        </label>

        {serverValidation?.valid && hasChanges && serverValidation.version && (
          <p className="muted small">
            Validated candidate version: <code>{serverValidation.version}</code>
          </p>
        )}

        <div className="decision-buttons">
          {canDirectActivate && (
            <button
              type="button"
              className="button primary"
              disabled={busy !== null || !isValid || !hasChanges}
              onClick={() => {
                setSubmitError(null);
                setConfirmOpen(true);
              }}
            >
              {busy === 'activate' ? 'Activating…' : 'Activate directly (Admin)'}
            </button>
          )}
          <button
            type="submit"
            className={canDirectActivate ? 'button' : 'button primary'}
            disabled={busy !== null || !isValid || !hasChanges || summary.trim() === ''}
          >
            {busy === 'propose' ? 'Proposing…' : 'Propose change (T3)'}
          </button>
          <button type="button" className="button" onClick={onCancel} disabled={busy !== null}>
            Cancel
          </button>
          {!hasChanges && <span className="muted small">Edit capabilities, rules, budgets, or YAML to apply changes.</span>}
        </div>

        {submitError && (
          <p className="error-note" role="alert">
            {submitError}
          </p>
        )}
      </form>

      {confirmOpen && (
        <ActivateConfirmModal
          open
          before={base.source}
          after={text}
          initialReason={summary.trim()}
          catalog={catalog}
          warnings={warnings}
          shadowedCount={shadowedList.length}
          busy={busy === 'activate'}
          error={submitError}
          onConfirm={(reason) => void handleDirectActivate(reason)}
          onClose={() => {
            setConfirmOpen(false);
            setSubmitError(null);
          }}
        />
      )}
    </div>
  );
}
