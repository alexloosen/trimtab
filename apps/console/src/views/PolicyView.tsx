import type { PolicyVersion, ShadowReport } from '@trimtab/core';
import { RISK_TIERS } from '@trimtab/core/domain';
import type { Breaker, Capability, Policy, PolicyRule } from '@trimtab/policy';
import { DEFAULT_POLICY_GUARDRAILS, shadowedRules } from '@trimtab/policy/codec';
import { useState } from 'react';
import { api } from '../api.ts';
import { PolicyDiff } from '../components/PolicyDiff.tsx';
import { PermissionChecker } from '../components/PermissionChecker.tsx';
import { PolicyEditor } from '../components/PolicyEditor.tsx';
import { TierBadge } from '../components/badges.tsx';
import { ErrorNote, PageHeader } from '../components/page.tsx';
import { POLICY_TOPICS, type PolicyRoute, type PolicyTopic } from '../lib/router.ts';
import { StatusPill, Disclosure } from '../components/ui/Primitives.tsx';
import { useToast } from '../components/ui/Toast.tsx';
import { ActorName, Time } from '../components/values.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { can, useSession } from '../lib/session.ts';

const DECISION_LABELS = { allow: 'runs automatically', queue: 'waits for a human', deny: 'is rejected' } as const;

const editors: Partial<Record<PolicyTopic, PolicyRoute['edit']>> = {
  capabilities: 'capabilities', rules: 'rules', tiers: 'tiers', budgets: 'budgets',
  breakers: 'breakers', trust: 'trust', guardrails: 'guardrails', source: 'yaml',
};

function editAgent(agentId: string) {
  window.location.hash = '#/policy?edit=capabilities&agent=' + encodeURIComponent(agentId);
}

export function PolicyView({ route }: { route: PolicyRoute }) {
  const { user } = useSession();
  const isAdmin = can(user, 'admin');
  const toast = useToast();
  const { version, bump } = useRefresh();
  const policy = useResource(`policy:${version}`, api.policy);
  const catalogRes = useResource(`policy-catalog:${version}`, api.policyCatalog);
  const shadowRes = useResource(`policy-shadow:${version}`, () => api.shadowReport(50));
  if (policy.error) return <ErrorNote error={policy.error} />;
  if (!policy.data) return <p className="muted">Loading policy…</p>;

  const { data } = policy;
  const catalog = catalogRes.data;
  const { topic, edit, agentId, restore } = route;
  const origin = route.incidentId ? '#/incidents/' + encodeURIComponent(route.incidentId)
    : route.fromAgent && agentId ? '#/agents/' + encodeURIComponent(agentId) + '/access'
    : restore ? '#/policy/history' : '#/policy';
  const editing = Boolean(edit || (!topic && agentId) || restore);
  const editor = topic ? editors[topic] : 'capabilities';
  const missing = data.agents && catalog
    ? catalog.managedRoleIds.filter(id => !data.agents?.[id]?.may.length)
    : [];

  function closeEditor() {
    window.location.replace(origin);
  }

  function task() {
    if (topic === 'check') return <PermissionChecker catalog={catalog} route={route} version={data.version} />;
    if (editing && !isAdmin) return <p className="hint">Only admins can change policy. You have read-only access.</p>;
    if (topic === 'history' || topic === 'source') {
      return <PolicyVersions route={route} active={data.version} isAdmin={isAdmin} />;
    }
    if (editing) return (
      <section className="card card-pad stack">
        <PolicyEditor
          activeVersion={data.version}
          initialTab={edit}
          initialAgentId={agentId}
          restoreSeq={restore}
          incidentId={route.incidentId}
          onActivated={(activated) => {
            toast.success(`Policy version ${activated.seq} (${activated.version}) activated.`);
            closeEditor();
            bump();
          }}
          onProposed={(action) => {
            toast.success('Policy change proposed for T3 approval.');
            window.location.replace(`#/cases/${action.caseId}`);
          }}
          onCancel={closeEditor}
        />
      </section>
    );
    switch (topic) {
      case 'tiers':
        return (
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
        );
      case 'rules': return <RulesSection policy={data} />;
      case 'capabilities': return <AgentsSection policy={data} isAdmin={isAdmin} onEditAgent={editAgent} />;
      case 'budgets': return <BudgetsSection policy={data} />;
      case 'breakers': return <BreakersSection policy={data} />;
      case 'trust': return <TrustRampSection policy={data} />;
      case 'guardrails': return <GuardrailsSection policy={data} />;
      default: return <PolicyOverview policy={data} isAdmin={isAdmin} />;
    }
  }

  return (
    <>
      {(topic || editing) && <a href={origin}>← {route.incidentId ? 'Incident' : route.fromAgent ? 'Agent permissions' : restore ? 'Version history' : 'Policy overview'}</a>}
      <PageHeader
        title={topic ? POLICY_TOPICS[topic] : 'Policy'}
        subtitle={
          <div className="row">
            <code>{data.version}</code>
            {catalog && <StatusPill tone="info" label={catalog.directActivationAllowed
              ? catalog.directActivationForced ? 'Direct activation enabled' : 'Solo admin can activate directly'
              : 'Another approver must approve changes'} />}
          </div>
        }
        actions={isAdmin && topic && editor && <a className="button" href={`#/policy?edit=${editor}`}>Edit policy</a>}
      />
      {catalogRes.error && <ErrorNote error={catalogRes.error} />}
      {shadowRes.error && <ErrorNote error={new Error('Shadow Mode status unavailable. ' + shadowRes.error.message)} />}
      {shadowRes.data && (shadowRes.data.enabled || (!editing && !topic && shadowRes.data.totalShadowed > 0)) &&
        <ShadowModeSection report={shadowRes.data} />}
      {missing.length > 0 && (
        <div className="callout warn" style={{ marginBottom: 18 }}>
          <strong>Missing capabilities</strong> · These managed roles cannot propose actions under the active policy.
          <div className="row">
            {missing.map(id => (
              <a key={id} href={isAdmin && !editing ? '#/policy?edit=capabilities&agent=' + encodeURIComponent(id) : '#/agents/' + encodeURIComponent(id)}>
                {isAdmin && !editing ? 'Edit ' : ''}{id}
              </a>
            ))}
          </div>
        </div>
      )}
      {task()}
    </>
  );
}

function PolicyOverview({ policy, isAdmin }: { policy: Policy; isAdmin: boolean }) {
  return (
    <div className="stack">
      <nav className="policy-tasks" aria-label="Policy tasks">
        <a href="#/policy/check" className="card card-pad">Check a permission</a>
        {isAdmin && <a className="card card-pad" href="#/policy?edit=capabilities">Change a policy</a>}
        <a href="#/policy/history" className="card card-pad">Version history</a>
      </nav>
      <section className="card card-pad stack-sm">
        <h2>Read the active policy</h2>
        {policy.description && <p className="muted">{policy.description}</p>}
        <nav className="policy-topics" aria-label="Policy topics">
          {Object.entries(POLICY_TOPICS).filter(([id]) => id !== 'history' && id !== 'check').map(([id, label]) => (
            <a key={id} href={'#/policy/' + id}>{label}</a>
          ))}
        </nav>
      </section>
    </div>
  );
}

function PolicyVersions({ route, active, isAdmin }: {
  route: PolicyRoute;
  active: string;
  isAdmin: boolean;
}) {
  const { version } = useRefresh();
  const versions = useResource(`policy-versions:${version}`, api.policyVersions);
  if (versions.error) return <ErrorNote error={versions.error} />;
  if (!versions.data) return <p>Loading history…</p>;
  const [current] = versions.data;
  if (!current) return <p>No policy versions yet.</p>;
  if (current.version !== active) return <p role="alert">The policy changed. Refresh before continuing.</p>;
  if (route.topic === 'source') return <PolicySource seq={current.seq} />;
  return <HistorySection versions={versions.data} isAdmin={isAdmin} />;
}

function PolicySource({ seq }: { seq: number }) {
  const source = useResource('source-' + seq, () => api.policyVersion(seq));
  if (source.error) return <ErrorNote error={source.error} />;
  if (!source.data) return <p>Loading source…</p>;
  return <pre className="card card-pad policy-source" tabIndex={0}>{source.data.source}</pre>;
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
  if (policy.budgets.length === 0 && policy.costBudgets.length === 0) return <p>No limits configured.</p>;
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
  if (policy.breakers.length === 0) return <p>No automatic pauses configured.</p>;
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
  if (policy.trustRamp.length === 0) return <p>No earned trust rules configured.</p>;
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

function HistorySection({ versions, isAdmin }: { versions: PolicyVersion[]; isAdmin: boolean }) {
  const [shown, setShown] = useState<number | null>(null);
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
                        <a className="button small" href={`#/policy/restore/${version.seq}`}>Restore this version</a>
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
          <strong>{report.enabled ? 'Shadow Mode is active · live actions can run' : 'Shadow Mode onboarding report'}</strong>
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
