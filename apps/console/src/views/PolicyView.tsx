import { RISK_TIERS, type PolicyVersion } from '@trimtab/core/domain';
import type { Breaker, Capability, Policy, PolicyRule } from '@trimtab/policy';
import { useState } from 'react';
import { api } from '../api.ts';
import { PolicyDiff } from '../components/PolicyDiff.tsx';
import { ProposeChangeForm } from '../components/ProposeChangeForm.tsx';
import { TierBadge } from '../components/badges.tsx';
import { ErrorNote, PageHeader } from '../components/page.tsx';
import { PlusIcon } from '../components/ui/Icons.tsx';
import { Tabs } from '../components/ui/Primitives.tsx';
import { ActorName, Time } from '../components/values.tsx';
import { useResource } from '../lib/resource.ts';
import { can, useSession } from '../lib/session.ts';

const DECISION_LABELS = { allow: 'runs automatically', queue: 'waits for a human', deny: 'is rejected' } as const;

type PolicyTab = 'active' | 'history';

/** The active policy as readable tables, plus guided T3 change proposals and full version history. */
export function PolicyView() {
  const { user } = useSession();
  const isAdmin = can(user, 'admin');
  const policy = useResource('policy', api.policy);
  const versions = useResource('policy-versions', api.policyVersions);
  const [tab, setTab] = useState<PolicyTab>('active');
  const [proposing, setProposing] = useState(false);

  if (policy.error) return <ErrorNote error={policy.error} />;
  if (!policy.data) return <p className="muted">Loading…</p>;
  const { data } = policy;

  return (
    <>
      <PageHeader
        title="Policy"
        subtitle={
          <div className="row">
            <code>{data.version}</code>
            {data.description && <span className="muted">{data.description}</span>}
          </div>
        }
        actions={
          isAdmin && !proposing && (
            <button type="button" className="button primary" onClick={() => setProposing(true)}>
              <PlusIcon size={14} /> Propose change
            </button>
          )
        }
      />

      {proposing && isAdmin && (
        <section className="card card-pad stack" style={{ marginBottom: 22 }}>
          <div>
            <h2>Propose a policy change</h2>
            <p className="muted small">
              A policy change is a critical (T3) action: it waits in the inbox until another person approves it, then applies immediately.
            </p>
          </div>
          <ProposeChangeForm onCancel={() => setProposing(false)} propose={api.proposePolicyChange} />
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

          <section className="section">
            <h2>Rules</h2>
            <p className="muted small">
              Checked top to bottom; the first rule that applies wins. A rule can apply to one agent or to some targets only. Anything no rule covers
              falls back to the last row.
            </p>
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
                  {data.rules.map((rule, i) => (
                    <tr key={i}>
                      <td>
                        <code>{rule.match}</code>
                      </td>
                      <td className={rule.agent || rule.target ? undefined : 'muted'}>{ruleScope(rule)}</td>
                      <td>
                        <TierBadge tier={rule.tier} />
                      </td>
                      <td className={rule.decision ? 'override' : 'muted'}>{rule.decision ?? data.tiers[rule.tier]}</td>
                      <td>{rule.reason}</td>
                    </tr>
                  ))}
                  <tr className="fallback-row">
                    <td>
                      <em>anything else</em>
                    </td>
                    <td className="muted">anyone</td>
                    <td>
                      <TierBadge tier={data.fallback.tier} />
                    </td>
                    <td className="muted">{data.tiers[data.fallback.tier]}</td>
                    <td>{data.fallback.reason}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <AgentsSection policy={data} />
          <BudgetsSection policy={data} />
          <BreakersSection policy={data} />
          <TrustRampSection policy={data} />
        </>
      ) : (
        <HistorySection versions={versions.data} error={versions.error} />
      )}
    </>
  );
}

/** Whom a rule applies to: an agent, a target, both, or anyone. */
function ruleScope(rule: PolicyRule): string {
  const target = Object.entries(rule.target ?? {}).map(([field, pattern]) => `${field} ${pattern}`);
  const parts = [...(rule.agent ? [rule.agent] : []), ...target];
  return parts.length > 0 ? parts.join(', ') : 'anyone';
}

function capabilityLabel(capability: Capability): string {
  const limits = Object.entries(capability.target).map(([field, pattern]) => `${field} ${pattern}`);
  return limits.length > 0 ? `${capability.match} (${limits.join(', ')})` : capability.match;
}

/** Who may propose what. Without an agents section, every agent may propose everything. */
function AgentsSection({ policy }: { policy: Policy }) {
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
                      <div className="chips">
                        {grant.may.map((capability) => (
                          <code key={capabilityLabel(capability)} className="chip">
                            {capabilityLabel(capability)}
                          </code>
                        ))}
                      </div>
                    </td>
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

function HistorySection({ versions, error }: { versions: PolicyVersion[] | undefined; error: Error | undefined }) {
  const [shown, setShown] = useState<number | null>(null);
  if (error) return <ErrorNote error={error} />;
  if (!versions) return <p className="muted">Loading history…</p>;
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
                  {previousOf(version.seq) && (
                    <div className="version-changes">
                      <button
                        type="button"
                        className="button small"
                        aria-expanded={shown === version.seq}
                        onClick={() => setShown(shown === version.seq ? null : version.seq)}
                      >
                        {shown === version.seq ? 'Hide changes' : 'Show changes'}
                      </button>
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
