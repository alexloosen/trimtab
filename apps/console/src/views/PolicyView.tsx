// Only types from @trimtab/core: its runtime code uses node:crypto and must not end up in the browser bundle.
import type { RiskTier } from '@trimtab/core';
import { api } from '../api.ts';
import { TierBadge } from '../components/badges.tsx';
import { ErrorNote, PageHeader } from '../components/page.tsx';
import { useResource } from '../lib/resource.ts';

const DECISION_LABELS = { allow: 'runs automatically', queue: 'waits for a human', deny: 'is rejected' } as const;
const RISK_TIERS = ['T0', 'T1', 'T2', 'T3'] as const satisfies readonly RiskTier[];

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
    </>
  );
}
