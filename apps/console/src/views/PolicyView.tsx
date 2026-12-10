import type { PolicyCatalogView, PolicyVersion, ShadowReport } from '@trimtab/core';
import { RISK_TIERS } from '@trimtab/core/domain';
import type { Breaker, Capability, Policy, PolicyRule } from '@trimtab/policy';
import { DEFAULT_POLICY_GUARDRAILS, shadowedRules } from '@trimtab/policy/codec';
import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { PolicyDiff } from '../components/PolicyDiff.tsx';
import { PolicyEditor, type PolicyEditorTab } from '../components/PolicyEditor.tsx';
import { TierBadge } from '../components/badges.tsx';
import { ErrorNote, PageHeader } from '../components/page.tsx';
import { PlusIcon } from '../components/ui/Icons.tsx';
import { Modal } from '../components/ui/Modal.tsx';
import { StatusPill, Tabs, Disclosure } from '../components/ui/Primitives.tsx';
import { useToast } from '../components/ui/Toast.tsx';
import { ActorName, Time } from '../components/values.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { can, useSession } from '../lib/session.ts';

const DECISION_LABELS = { allow: 'runs automatically', queue: 'waits for a human', deny: 'is rejected' } as const;

type PolicyTab = 'active' | 'history';

/** The active policy as readable tables, full structured Policy Editor, and version history with 1-click rollback. */
export function PolicyView({
  initialEditTab,
  initialAgentId,
}: {
  initialEditTab?: PolicyEditorTab;
  initialAgentId?: string;
} = {}) {
  const { user } = useSession();
  const isAdmin = can(user, 'admin');
  const toast = useToast();
  const { version, bump } = useRefresh();

  const policy = useResource(`policy:${version}`, api.policy);
  const versions = useResource(`policy-versions:${version}`, api.policyVersions);
  const catalogRes = useResource(`policy-catalog:${version}`, api.policyCatalog);
  const shadowRes = useResource(`policy-shadow:${version}`, () => api.shadowReport(50));

  const [tab, setTab] = useState<PolicyTab>('active');
  const [editing, setEditing] = useState(Boolean(initialEditTab || initialAgentId));
  const [editTab, setEditTab] = useState<PolicyEditorTab>(initialEditTab ?? 'capabilities');
  const [editAgentId, setEditAgentId] = useState<string | undefined>(initialAgentId);

  if (policy.error) return <ErrorNote error={policy.error} />;
  if (!policy.data) return <p className="muted">Loading…</p>;

  const { data } = policy;
  const catalog = catalogRes.data ?? null;
  const ungrantedRoles =
    data.agents && catalog
      ? catalog.managedRoleIds.filter((roleId) => !data.agents?.[roleId] || data.agents[roleId].may.length === 0)
      : [];

  function openEditor(nextTab: PolicyEditorTab, agentId?: string) {
    setEditTab(nextTab);
    setEditAgentId(agentId);
    setEditing(true);
    setTab('active');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function closeEditor() {
    setEditing(false);
    if (window.location.hash.includes('?')) {
      window.location.hash = '#/policy';
    }
  }

  return (
    <>
      <PageHeader
        title="Policy"
        subtitle={
          <div className="row" style={{ gap: 8 }}>
            <code>{data.version}</code>
            {catalog && (
              <StatusPill
                tone={catalog.directActivationAllowed ? 'info' : 'connected'}
                label={
                  catalog.directActivationAllowed
                    ? catalog.directActivationForced
                      ? 'Direct activation enabled'
                      : 'Solo-admin (direct activation)'
                    : `Four-eyes (${catalog.activeAdminCount} admins)`
                }
              />
            )}
            {data.description && <span className="muted">{data.description}</span>}
          </div>
        }
        actions={
          isAdmin &&
          (editing ? (
            <button type="button" className="button" onClick={closeEditor}>
              Close editor
            </button>
          ) : (
            <button type="button" className="button primary" onClick={() => openEditor('capabilities')}>
              <PlusIcon size={14} /> Edit policy
            </button>
          ))
        }
      />

      {shadowRes.data && (shadowRes.data.enabled || shadowRes.data.totalShadowed > 0) && (
        <ShadowModeSection report={shadowRes.data} />
      )}

      {!editing && ungrantedRoles.length > 0 && (
        <div className="callout warn" style={{ marginBottom: 18 }}>
          <div className="row-between" style={{ gap: 12 }}>
            <div>
              <strong>Missing capabilities:</strong> Managed {ungrantedRoles.length === 1 ? 'role' : 'roles'}{' '}
              {ungrantedRoles.map((roleId, index) => (
                <span key={roleId}>
                  {index > 0 && ', '}
                  <a href={`#/agents/${encodeURIComponent(roleId)}`}>
                    <code>{roleId}</code>
                  </a>
                </span>
              ))}{' '}
              {ungrantedRoles.length === 1 ? 'has' : 'have'} no capabilities in the active policy and will be denied all actions.
            </div>
            {isAdmin && (
              <div className="row" style={{ gap: 6 }}>
                {ungrantedRoles.map((roleId) => (
                  <button
                    key={roleId}
                    type="button"
                    className="button small"
                    onClick={() => openEditor('capabilities', roleId)}
                  >
                    Edit {roleId} →
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {editing && isAdmin && (
        <section className="card card-pad stack" style={{ marginBottom: 22 }}>
          <PolicyEditor
            initialTab={editTab}
            initialAgentId={editAgentId}
            allowDirectActivate
            onActivated={(activated) => {
              toast.success(`Policy version ${activated.seq} (${activated.version}) activated.`);
              closeEditor();
              bump();
            }}
            onProposed={(action) => {
              toast.success('Policy change proposed for T3 approval.');
              closeEditor();
              window.location.hash = `#/cases/${action.caseId}`;
            }}
            onCancel={closeEditor}
          />
        </section>
      )}

      <div style={{ marginBottom: 20 }}>
        <Tabs
          active={tab}
          onChange={setTab}
          tabs={[
            { id: 'active', label: 'Active Policy' },
            { id: 'history', label: 'Version History', count: versions.data?.length },
          ]}
        />
      </div>

      {tab === 'active' ? (
        <>
          <section className="section" style={{ marginTop: 0 }}>
            <h2>Tiers</h2>
            <ul className="tier-list">
              {RISK_TIERS.map((tier) => (
                <li key={tier}>
                  <TierBadge tier={tier} /> {DECISION_LABELS[data.tiers[tier]]}
                </li>
              ))}
            </ul>
          </section>

          <RulesSection policy={data} />
          <AgentsSection policy={data} isAdmin={isAdmin && !editing} onEditAgent={(agentId) => openEditor('capabilities', agentId)} />
          <BudgetsSection policy={data} />
          <BreakersSection policy={data} />
          <TrustRampSection policy={data} />
          <GuardrailsSection policy={data} />
        </>
      ) : (
        <HistorySection
          versions={versions.data}
          error={versions.error}
          isAdmin={isAdmin}
          catalog={catalog}
          onRestored={(result) => {
            if (result.mode === 'activated') {
              toast.success(`Restored policy (now active as version ${result.version.seq}).`);
              bump();
            } else {
              toast.success('Rollback proposed as T3 policy change.');
              window.location.hash = `#/cases/${result.action.caseId}`;
            }
          }}
        />
      )}
    </>
  );
}

function RulesSection({ policy }: { policy: Policy }) {
  const shadowed = shadowedRules(policy);
  const shadowedMap = new Map(shadowed.map((entry) => [entry.index, entry]));
  return (
    <section className="section">
      <h2>Rules</h2>
      <p className="muted small">
        Checked top to bottom; the first rule that applies wins. A rule can apply to one agent or to some targets only. Anything no rule covers falls
        back to the last row.
      </p>
      {shadowed.length > 0 && (
        <div className="callout warn">
          <strong>{shadowed.length} shadowed {shadowed.length === 1 ? 'rule' : 'rules'}:</strong> earlier rules match everything{' '}
          {shadowed.length === 1 ? 'it covers' : 'they cover'}.
        </div>
      )}
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Action type</th>
              <th>For</th>
              <th>Tier</th>
              <th>Decision</th>
              <th>Reason</th>
            </tr>
          </thead>
          <tbody>
            {policy.rules.map((rule, i) => {
              const shadow = shadowedMap.get(i);
              return (
                <tr key={i}>
                  <td>
                    <code>{rule.match}</code>
                    {shadow && (
                      <div style={{ marginTop: 4 }}>
                        <span className="badge pill-warning">shadowed by {shadow.by}</span>
                      </div>
                    )}
                  </td>
                  <td className={rule.agent || rule.target || rule.paths || rule.evidence ? undefined : 'muted'}>{ruleScope(rule)}</td>
                  <td>
                    <TierBadge tier={rule.tier} />
                  </td>
                  <td className={rule.decision ? 'override' : 'muted'}>{rule.decision ?? policy.tiers[rule.tier]}</td>
                  <td>{rule.reason}</td>
                </tr>
              );
            })}
            <tr className="fallback-row">
              <td>
                <em>anything else</em>
              </td>
              <td className="muted">anyone</td>
              <td>
                <TierBadge tier={policy.fallback.tier} />
              </td>
              <td className="muted">{policy.tiers[policy.fallback.tier]}</td>
              <td>{policy.fallback.reason}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Whom a rule applies to: an agent, target constraints, touched paths, verification evidence, or anyone. */
function ruleScope(rule: PolicyRule): string {
  const target = Object.entries(rule.target ?? {}).map(([field, pattern]) => `${field} ${pattern}`);
  const paths = [
    ...(rule.paths?.any ? [`paths.any: ${rule.paths.any.join(', ')}`] : []),
    ...(rule.paths?.only ? [`paths.only: ${rule.paths.only.join(', ')}`] : []),
    ...(rule.paths?.none ? [`paths.none: ${rule.paths.none.join(', ')}`] : []),
  ];
  const evidence = [
    ...(rule.evidence?.checksPassed !== undefined ? [`checksPassed=${String(rule.evidence.checksPassed)}`] : []),
    ...(rule.evidence?.reviewerApproved !== undefined ? [`reviewerApproved=${String(rule.evidence.reviewerApproved)}`] : []),
  ];
  const parts = [...(rule.agent ? [rule.agent] : []), ...target, ...paths, ...evidence];
  return parts.length > 0 ? parts.join(', ') : 'anyone';
}

function capabilityLabel(capability: Capability): string {
  const limits = Object.entries(capability.target).map(([field, pattern]) => `${field} ${pattern}`);
  return limits.length > 0 ? `${capability.match} (${limits.join(', ')})` : capability.match;
}

/** Who may propose what. Without an agents section, every agent may propose everything. */
function AgentsSection({
  policy,
  isAdmin,
  onEditAgent,
}: {
  policy: Policy;
  isAdmin: boolean;
  onEditAgent: (agentId: string) => void;
}) {
  return (
    <section className="section">
      <h2>Capabilities</h2>
      {!policy.agents ? (
        <p className="hint">This policy grants no capabilities, so every registered agent may propose every action type.</p>
      ) : (
        <>
          <p className="muted small">What each agent may propose. An agent missing here may propose nothing; anything else it tries is rejected.</p>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>May propose</th>
                  {isAdmin && <th />}
                </tr>
              </thead>
              <tbody>
                {Object.entries(policy.agents).map(([agentId, grant]) => (
                  <tr key={agentId}>
                    <td>
                      <a href={`#/agents/${encodeURIComponent(agentId)}`}>
                        <code>{agentId}</code>
                      </a>
                    </td>
                    <td className="wide">
                      {grant.may.length === 0 ? (
                        <span className="muted small">None</span>
                      ) : (
                        <div className="chips">
                          {grant.may.map((capability) => (
                            <code key={capabilityLabel(capability)} className="chip">
                              {capabilityLabel(capability)}
                            </code>
                          ))}
                        </div>
                      )}
                    </td>
                    {isAdmin && (
                      <td className="nowrap">
                        {agentId !== 'trimtab' && (
                          <button type="button" className="button small ghost" onClick={() => onEditAgent(agentId)}>
                            Edit
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

function BudgetsSection({ policy }: { policy: Policy }) {
  if (policy.budgets.length === 0 && policy.costBudgets.length === 0) return null;
  return (
    <section className="section">
      <h2>Budgets</h2>
      <p className="muted small">
        Limits per agent. Beyond an action budget, an action waits for a human or is refused, even if its rule would let it run; beyond a cost budget,
        runs stop or don't start.
      </p>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Action type</th>
              <th className="num">At most</th>
              <th>Beyond that</th>
              <th>Why</th>
            </tr>
          </thead>
          <tbody>
            {policy.costBudgets.map((budget) => (
              <tr key={`cost-${budget.per}-${budget.usd}`}>
                <td className="muted">model cost of runs</td>
                <td className="num nowrap">
                  {budget.usd} USD per {budget.per}
                </td>
                <td className="muted">{budget.per === 'run' ? 'the run stops' : 'no new runs start'}</td>
                <td>{budget.reason}</td>
              </tr>
            ))}
            {policy.budgets.map((budget) => (
              <tr key={`${budget.match}-${budget.per}-${budget.onExceed}`}>
                <td>
                  <code>{budget.match}</code>
                </td>
                <td className="num nowrap">
                  {budget.max} per {budget.per}
                </td>
                <td className={budget.onExceed === 'deny' ? 'override' : 'muted'}>{budget.onExceed === 'deny' ? 'rejected' : 'waits for a human'}</td>
                <td>{budget.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const SCOPE_LABELS = { agent: 'pauses the agent', pipeline: 'pauses the pipeline', halt: 'halts everything' } as const;
const typesOf = (match: string) => (match === '**' ? '' : `${match} `);

function breakerCondition(breaker: Breaker): string {
  switch (breaker.when) {
    case 'repeat':
      return `the same ${typesOf(breaker.match)}action ${breaker.count} times within ${breaker.minutes} min`;
    case 'rejections':
      return `${breaker.count} of the last ${breaker.of} ${typesOf(breaker.match)}actions rejected`;
    case 'failures':
      return `the last ${breaker.count} ${typesOf(breaker.match)}executions failed`;
    case 'cost':
      return `runs cost more than ${breaker.usd} USD within ${breaker.minutes} min`;
  }
}

function BreakersSection({ policy }: { policy: Policy }) {
  if (policy.breakers.length === 0) return null;
  return (
    <section className="section">
      <h2>Circuit breakers</h2>
      <p className="muted small">Per agent. When one trips, it stops what it names and opens an incident.</p>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Breaker</th>
              <th>Trips when</th>
              <th>Then it</th>
              <th>Why</th>
            </tr>
          </thead>
          <tbody>
            {policy.breakers.map((breaker) => (
              <tr key={breaker.name}>
                <td>
                  <code>{breaker.name}</code>
                </td>
                <td>{breakerCondition(breaker)}</td>
                <td className="nowrap">{SCOPE_LABELS[breaker.pause]}</td>
                <td>{breaker.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function TrustRampSection({ policy }: { policy: Policy }) {
  if (policy.trustRamp.length === 0) return null;
  return (
    <section className="section">
      <h2>Trust ramp</h2>
      <p className="muted small">
        Once a person approved an agent's actions of a type this many times in a row without changing them, Trimtab proposes letting that agent's
        actions of that type through. Another person approves the change; each agent's page shows its track record.
      </p>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Action type</th>
              <th className="num">Clean approvals in a row</th>
              <th>Why</th>
            </tr>
          </thead>
          <tbody>
            {policy.trustRamp.map((ramp) => (
              <tr key={ramp.match}>
                <td>
                  <code>{ramp.match}</code>
                </td>
                <td className="num">{ramp.after}</td>
                <td>{ramp.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function RestoreVersionModal({
  targetSeq,
  activeSeq,
  directAllowed,
  onRestored,
  onClose,
}: {
  targetSeq: number;
  activeSeq: number;
  directAllowed: boolean;
  onRestored: (result: Awaited<ReturnType<typeof api.rollbackPolicyVersion>>) => void;
  onClose: () => void;
}) {
  const sources = useResource(`policy-rollback-${activeSeq}-${targetSeq}`, () =>
    Promise.all([api.policyVersion(activeSeq), api.policyVersion(targetSeq)]),
  );
  const [reason, setReason] = useState(`Rollback to version ${targetSeq}`);
  const [busy, setBusy] = useState<'direct' | 'propose' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pair = sources.data;
  const sameContent = pair ? pair[0].source === pair[1].source : false;

  async function submitRollback(mode: 'direct' | 'propose') {
    setBusy(mode);
    setError(null);
    try {
      const result = await api.rollbackPolicyVersion(targetSeq, { reason: reason.trim() || undefined, mode });
      onRestored(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(null);
    }
  }

  function handleFormSubmit(event: FormEvent) {
    event.preventDefault();
    void submitRollback(directAllowed ? 'direct' : 'propose');
  }

  return (
    <Modal
      open
      wide
      title={`Restore policy version ${targetSeq}?`}
      subtitle={
        directAllowed
          ? 'Solo-admin / direct mode: restores this historical YAML as a new active policy version immediately.'
          : 'Four-eyes mode: creates a T3 policy.change action for another person to approve.'
      }
      onClose={busy !== null ? () => undefined : onClose}
      footer={
        <>
          <button type="button" className="button" onClick={onClose} disabled={busy !== null}>
            Cancel
          </button>
          {directAllowed && (
            <button
              type="button"
              className="button"
              disabled={busy !== null || !pair || sameContent || !reason.trim()}
              onClick={() => void submitRollback('propose')}
            >
              {busy === 'propose' ? 'Proposing…' : 'Propose rollback (T3)'}
            </button>
          )}
          <button
            type="submit"
            form="restore-policy-form"
            className="button primary"
            disabled={busy !== null || !pair || sameContent || !reason.trim()}
          >
            {busy !== null ? 'Working…' : directAllowed ? 'Restore directly' : 'Propose rollback (T3)'}
          </button>
        </>
      }
    >
      <form id="restore-policy-form" className="stack" onSubmit={handleFormSubmit}>
        {sources.error && <ErrorNote error={sources.error} />}
        {!pair && !sources.error && <p className="muted">Loading version diff…</p>}
        {pair && sameContent && (
          <p className="hint">Version {targetSeq} is identical to the currently active version {activeSeq}; there is nothing to restore.</p>
        )}
        {pair && !sameContent && (
          <>
            <label className="field">
              <span>Reason</span>
              <input value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={2000} disabled={busy !== null} />
            </label>
            <PolicyDiff
              before={pair[0].source}
              after={pair[1].source}
              label={`Restoring version ${targetSeq} (${pair[1].version}) over active version ${activeSeq}`}
            />
          </>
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

function HistorySection({
  versions,
  error,
  isAdmin,
  catalog,
  onRestored,
}: {
  versions: PolicyVersion[] | undefined;
  error: Error | undefined;
  isAdmin: boolean;
  catalog: PolicyCatalogView | null;
  onRestored: (result: Awaited<ReturnType<typeof api.rollbackPolicyVersion>>) => void;
}) {
  const [shown, setShown] = useState<number | null>(null);
  const [restoreSeq, setRestoreSeq] = useState<number | null>(null);
  if (error) return <ErrorNote error={error} />;
  if (!versions) return <p className="muted">Loading history…</p>;
  const activeVersion = versions[0];
  const previousOf = (seq: number): PolicyVersion | undefined => versions[versions.findIndex((version) => version.seq === seq) + 1];

  return (
    <section className="section" style={{ marginTop: 0 }}>
      <p className="muted small" style={{ marginBottom: 12 }}>
        The newest version is active. Every decision in the audit log records the exact policy version it was made under.
      </p>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Version</th>
              <th>Activated</th>
              <th>By</th>
              <th>Why</th>
            </tr>
          </thead>
          <tbody>
            {versions.map((version, i) => (
              <tr key={version.seq}>
                <td className="nowrap">
                  {version.seq} <code className="policy-version">{version.version}</code>
                  {i === 0 && <span className="badge active-badge">active</span>}
                  {(previousOf(version.seq) || (isAdmin && i > 0)) && (
                    <div className="version-changes row" style={{ gap: 6 }}>
                      {previousOf(version.seq) && (
                        <button
                          type="button"
                          className="button small"
                          aria-expanded={shown === version.seq}
                          onClick={() => setShown(shown === version.seq ? null : version.seq)}
                        >
                          {shown === version.seq ? 'Hide changes' : 'Show changes'}
                        </button>
                      )}
                      {isAdmin && i > 0 && (
                        <button type="button" className="button small" onClick={() => setRestoreSeq(version.seq)}>
                          Restore this version
                        </button>
                      )}
                    </div>
                  )}
                </td>
                <td className="nowrap">
                  <Time iso={version.activatedAt} />
                </td>
                <td>{version.change ? <ChangeAuthors change={version.change} /> : <ActorName actor={version.activatedBy} />}</td>
                <td>{version.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {shown !== null && previousOf(shown) && <VersionChanges seq={shown} previous={previousOf(shown)?.seq ?? shown} />}
      {restoreSeq !== null && activeVersion && (
        <RestoreVersionModal
          targetSeq={restoreSeq}
          activeSeq={activeVersion.seq}
          directAllowed={Boolean(catalog?.directActivationAllowed)}
          onRestored={(result) => {
            setRestoreSeq(null);
            onRestored(result);
          }}
          onClose={() => setRestoreSeq(null)}
        />
      )}
    </section>
  );
}

function ChangeAuthors({ change }: { change: NonNullable<PolicyVersion['change']> }) {
  return (
    <span className="change-authors">
      {change.requestedBy && (
        <>
          proposed by <ActorName actor={change.requestedBy} />
        </>
      )}
      {change.approvedBy && (
        <>
          , approved by <ActorName actor={change.approvedBy} />
        </>
      )}{' '}
      <a href={`#/cases/${change.caseId}`}>case</a>
    </span>
  );
}

function VersionChanges({ seq, previous }: { seq: number; previous: number }) {
  const sources = useResource(`policy-diff-${previous}-${seq}`, () => Promise.all([api.policyVersion(previous), api.policyVersion(seq)]));
  if (sources.error) return <ErrorNote error={sources.error} />;
  if (!sources.data) return <p className="muted">Loading…</p>;
  const [before, after] = sources.data;
  return <PolicyDiff before={before.source} after={after.source} label={`Version ${after.seq} compared with version ${before.seq}`} />;
}

function GuardrailsSection({ policy }: { policy: Policy }) {
  const cfg = policy.guardrails ?? DEFAULT_POLICY_GUARDRAILS;
  const actionTone = (action: 'deny' | 'escalate' | 'off') =>
    action === 'deny' ? 'error' : action === 'escalate' ? 'warning' : 'off';
  const actionLabel = (action: 'deny' | 'escalate' | 'off') =>
    action === 'deny' ? 'deny & redact' : action === 'escalate' ? 'escalate to T3' : 'off';

  return (
    <section className="section">
      <h2>Payload guardrails</h2>
      <p className="muted small">
        Deterministic secret &amp; PII scanners run on outbound actions before anything leaves Trimtab. Raw secrets are redacted before denied
        proposals are stored.
      </p>
      <div className="card card-pad stack-sm">
        <dl className="facts">
          <div>
            <dt>Secrets (API keys, tokens, private keys, JWTs)</dt>
            <dd>
              <StatusPill tone={actionTone(cfg.secrets)} label={actionLabel(cfg.secrets)} />
            </dd>
          </div>
          <div>
            <dt>PII (Luhn credit cards, IBANs, SSNs)</dt>
            <dd>
              <StatusPill tone={actionTone(cfg.pii)} label={actionLabel(cfg.pii)} />
            </dd>
          </div>
          <div>
            <dt>Scanned action types</dt>
            <dd>
              {cfg.match.length > 0 ? (
                <div className="chips">
                  {cfg.match.map((pattern) => (
                    <code key={pattern} className="chip">
                      {pattern}
                    </code>
                  ))}
                </div>
              ) : (
                <span className="muted">Default outbound types (mail, PRs, issues) + all n8n webhooks</span>
              )}
            </dd>
          </div>
        </dl>
        {cfg.customPatterns.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Custom rule</th>
                  <th>Kind</th>
                  <th>Pattern</th>
                </tr>
              </thead>
              <tbody>
                {cfg.customPatterns.map((rule) => (
                  <tr key={rule.name}>
                    <td>
                      <code>{rule.name}</code>
                    </td>
                    <td>{rule.kind}</td>
                    <td>
                      <code>{rule.pattern}</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

function ShadowModeSection({ report }: { report: ShadowReport }) {
  return (
    <div className={report.enabled ? 'callout warn stack-sm' : 'callout info stack-sm'} style={{ marginBottom: 18 }}>
      <div className="row-between" style={{ gap: 12, flexWrap: 'wrap' }}>
        <div>
          <strong>{report.enabled ? 'Shadow Mode is active (observe-only)' : 'Shadow Mode onboarding report'}</strong>
          <p className="small" style={{ margin: '4px 0 0' }}>
            {report.enabled
              ? `Matching actions (${report.match.length > 0 ? report.match.join(', ') : 'all non-governance actions'}) are allowed through while recording what this policy would have queued, denied, or tripped. policy.change and global halt remain enforced.`
              : 'Historical actions observed while Shadow Mode was enabled.'}
          </p>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span className="badge">Shadowed: {report.totalShadowed} / {report.totalEvaluated}</span>
          <StatusPill tone="warning" label={`Would queue: ${report.wouldQueue}`} />
          <StatusPill tone="error" label={`Would deny: ${report.wouldDeny}`} />
          {report.wouldTrip > 0 && <StatusPill tone="error" label={`Would trip breaker: ${report.wouldTrip}`} />}
        </div>
      </div>

      {report.byAgentAndType.length > 0 && (
        <Disclosure title={`Shadow Mode impact breakdown (${report.byAgentAndType.length} agent/type pairs, ${report.recent.length} recent entries)`}>
          <div className="stack-sm">
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Agent</th>
                    <th>Action type</th>
                    <th className="num">Would queue</th>
                    <th className="num">Would deny</th>
                    <th className="num">Would trip breaker</th>
                  </tr>
                </thead>
                <tbody>
                  {report.byAgentAndType.map((row) => (
                    <tr key={`${row.agentId}:${row.actionType}`}>
                      <td>
                        <code>{row.agentId}</code>
                      </td>
                      <td>
                        <code>{row.actionType}</code>
                      </td>
                      <td className="num">{row.wouldQueue}</td>
                      <td className="num">{row.wouldDeny}</td>
                      <td className="num">{row.wouldTrip}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {report.recent.length > 0 && (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Seq</th>
                      <th>Action</th>
                      <th>Agent</th>
                      <th>Would have</th>
                      <th>Reason</th>
                      <th>When</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.recent.slice(0, 20).map((entry) => (
                      <tr key={entry.seq}>
                        <td className="mono">#{entry.seq}</td>
                        <td>
                          {entry.caseId ? (
                            <a href={`#/cases/${entry.caseId}`}>
                              <code>{entry.actionType}</code>
                            </a>
                          ) : (
                            <code>{entry.actionType}</code>
                          )}
                        </td>
                        <td>
                          <code>{entry.agentId}</code>
                        </td>
                        <td className="nowrap">
                          <TierBadge tier={entry.wouldHaveTier} /> {entry.wouldHaveDecided}
                          {entry.wouldHaveTripped ? ` (breaker: ${entry.wouldHaveTripped})` : ''}
                        </td>
                        <td className="small">{entry.wouldHaveReason}</td>
                        <td className="nowrap">
                          <Time iso={entry.at} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </Disclosure>
      )}
    </div>
  );
}
