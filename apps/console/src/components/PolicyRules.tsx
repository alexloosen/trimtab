import type { PolicyActionTypeInfo } from '@trimtab/core';
import type { PolicyDraft, PolicyRule } from '@trimtab/policy';
import { requireApproval } from '@trimtab/policy/codec';
import { useState } from 'react';

export function ApprovalRule({ draft, agents, actions, initialAgent, insert, disabled }: {
  draft: PolicyDraft;
  agents: string[];
  actions: PolicyActionTypeInfo[];
  initialAgent: string;
  insert: (index: number, rule: PolicyRule) => void;
  disabled: boolean;
}) {
  const [agent, setAgent] = useState(initialAgent);
  const [type, setType] = useState('');
  const spec = actions.find(item => item.type === type);
  const change = spec && agents.includes(agent) ? requireApproval(draft, agent, type, spec.reversible) : null;

  return (
    <section className="card card-pad stack-sm">
      <h3>Require approval for one agent</h3>
      <p className="muted small">This changes how a proposal is reviewed. Edit “May propose” to change access.</p>
      <div className="field-row">
        <label className="field">
          <span>Which agent?</span>
          <input list="policy-agent-ids" value={agent} onChange={event => setAgent(event.target.value)} />
        </label>
        <label className="field">
          <span>Which action?</span>
          <input list="approval-actions" value={type} onChange={event => setType(event.target.value)} placeholder="mail.send" />
          <datalist id="approval-actions">
            {actions.map(action => <option key={action.type} value={action.type}>{action.description}</option>)}
          </datalist>
        </label>
      </div>
      {change && <p role="status">{change.explanation}</p>}
      {type && !change && <p className="hint">Select a known agent and action.</p>}
      {change?.kind === 'insert' && <div>
        <button type="button" className="button" disabled={disabled} onClick={() => insert(change.index, change.rule)}>
          Require approval
        </button>
      </div>}
    </section>
  );
}

export function RuleConditions({ rule, update }: { rule: PolicyRule; update: (patch: Partial<PolicyRule>) => void }) {
  return (
    <div className="stack-sm">
      <p>Enter one glob per line. A rule with path conditions requires known changed paths.</p>
      {(['any', 'only', 'none'] as const).map(key => (
        <label key={key} className="field">
          <span>Paths · {key}</span>
          <textarea rows={2} value={rule.paths?.[key]?.join('\n') ?? ''} onChange={event => {
            const paths = { ...rule.paths };
            if (event.target.value) paths[key] = event.target.value.split('\n');
            else delete paths[key];
            update({ paths: Object.keys(paths).length ? paths : undefined });
          }} />
        </label>
      ))}
      {(['checksPassed', 'reviewerApproved'] as const).map(key => (
        <label key={key} className="field">
          <span>{key === 'checksPassed' ? 'Checks passed' : 'Reviewer approved'}</span>
          <select value={String(rule.evidence?.[key] ?? '')} onChange={event => {
            const evidence = { ...rule.evidence };
            if (event.target.value) evidence[key] = event.target.value === 'true';
            else delete evidence[key];
            update({ evidence: Object.keys(evidence).length ? evidence : undefined });
          }}>
            <option value="">No condition</option>
            <option value="true">Must be true</option>
            <option value="false">Must be false</option>
          </select>
        </label>
      ))}
    </div>
  );
}
