import { RISK_TIERS } from '@trimtab/core/domain';
import type { Breaker, Capability, Policy } from '@trimtab/policy';
import { api } from '../api.ts';
import { TierBadge } from '../components/badges.tsx';
import { ErrorNote, PageHeader } from '../components/page.tsx';
import { useResource } from '../lib/resource.ts';

const DECISION_LABELS = { allow: 'runs automatically', queue: 'waits for a human', deny: 'is rejected' } as const;

/** The active policy as a table a non-developer can read. */
export function PolicyView() {
  const policy = useResource('policy', api.policy);
  if (policy.error) return <ErrorNote error={policy.error} />;
  if (!policy.data) return <p className="muted">Loading…</p>;
  const { data } = policy;

  return (
    <>
      <PageHeader title="Policy">
        <code>{data.version}</code>
      </PageHeader>
      {data.description && <p className="lead">{data.description}</p>}

      <section className="section">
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
        <p className="muted small">Checked top to bottom; the first match wins. Anything no rule covers falls back to the last row.</p>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Action type</th>
                <th>Tier</th>
                <th>Decision</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {data.rules.map((rule) => (
                <tr key={rule.match}>
                  <td>
                    <code>{rule.match}</code>
                  </td>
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
    </>
  );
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
                      <code>{agentId}</code>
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

/** `mail.* ` for a restricted breaker, nothing for one that covers every type. */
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

/** What Trimtab treats as abnormal (ADR 0015); a tripped breaker stops its scope and opens an incident. */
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
