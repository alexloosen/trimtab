import { diffLines, RISK_TIERS, type DiffLine, type PolicyVersion } from '@trimtab/core/domain';
import type { Breaker, Capability, Policy } from '@trimtab/policy';
import { useState } from 'react';
import { api } from '../api.ts';
import { TierBadge } from '../components/badges.tsx';
import { ErrorNote, PageHeader } from '../components/page.tsx';
import { ActorName, Time } from '../components/values.tsx';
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
      <HistorySection />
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

/** Every version the policy has had (ADR 0018), the active one first, with what each one changed. */
function HistorySection() {
  const versions = useResource('policy-versions', api.policyVersions);
  const [shown, setShown] = useState<number | null>(null);
  if (versions.error) return <ErrorNote error={versions.error} />;
  if (!versions.data) return null;
  const list = versions.data;
  const previousOf = (seq: number): PolicyVersion | undefined => list[list.findIndex((version) => version.seq === seq) + 1];

  return (
    <section className="section">
      <h2>History</h2>
      <p className="muted small">The newest version is the one that applies. Each decision in the audit log names the version it was made under.</p>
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
            {list.map((version, i) => (
              <tr key={version.seq}>
                <td className="nowrap">
                  {version.seq} <code className="policy-version">{version.version}</code>
                  {i === 0 && <span className="badge active-badge">active</span>}
                  {/* In the first column, so it stays in view where the table scrolls on a phone. */}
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
                <td>
                  <ActorName actor={version.activatedBy} />
                </td>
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

/** Lines kept around each change, so it can be read in place. */
const CONTEXT_LINES = 2;

/** The changed lines with a little context; long unchanged stretches are folded. */
function visibleLines(lines: DiffLine[]): (DiffLine | { kind: 'folded'; count: number })[] {
  const near = lines.map((_, i) => lines.slice(Math.max(0, i - CONTEXT_LINES), i + CONTEXT_LINES + 1).some((line) => line.kind !== 'same'));
  const result: (DiffLine | { kind: 'folded'; count: number })[] = [];
  lines.forEach((line, i) => {
    if (near[i]) return void result.push(line);
    const last = result.at(-1);
    if (last?.kind === 'folded') last.count++;
    else result.push({ kind: 'folded', count: 1 });
  });
  return result;
}

const MARKS = { same: ' ', added: '+', removed: '-' } as const;

function VersionChanges({ seq, previous }: { seq: number; previous: number }) {
  const sources = useResource(`policy-diff-${previous}-${seq}`, () => Promise.all([api.policyVersion(previous), api.policyVersion(seq)]));
  if (sources.error) return <ErrorNote error={sources.error} />;
  if (!sources.data) return <p className="muted">Loading…</p>;
  const [before, after] = sources.data;
  const lines = diffLines(before.source, after.source);

  return (
    <div className="policy-diff">
      <p className="muted small">
        Version {after.seq} compared with version {before.seq}:{' '}
        {lines.some((line) => line.kind !== 'same') ? 'removed lines in red, added lines in green.' : 'the same text.'}
      </p>
      <pre className="diff" aria-label={`Changes from version ${before.seq} to version ${after.seq}`}>
        {visibleLines(lines).map((line, i) =>
          line.kind === 'folded' ? (
            <span key={i} className="diff-folded">
              {`… ${line.count} unchanged line${line.count === 1 ? '' : 's'}`}
            </span>
          ) : (
            <span key={i} className={`diff-${line.kind}`}>
              {`${MARKS[line.kind]} ${line.text}`}
            </span>
          ),
        )}
      </pre>
    </div>
  );
}
