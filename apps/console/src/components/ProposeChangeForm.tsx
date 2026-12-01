import type { Action, RiskTier } from '@trimtab/core';
import { RISK_TIERS } from '@trimtab/core/domain';
import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { useResource } from '../lib/resource.ts';
import { ErrorNote } from './page.tsx';
import { PolicyDiff } from './PolicyDiff.tsx';
import { PlusIcon } from './ui/Icons.tsx';
import { Disclosure } from './ui/Primitives.tsx';

function quoteYaml(value: string): string {
  if (/^[a-zA-Z0-9._/-]+$/.test(value)) return value;
  return JSON.stringify(value);
}

/** Inserts a YAML list item right after a top-level section key (creating the section if missing). */
function insertIntoTopList(source: string, section: 'rules' | 'budgets', itemBlock: string): string {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const idx = lines.findIndex((line) => line.trim() === `${section}:`);
  if (idx !== -1) {
    lines.splice(idx + 1, 0, itemBlock);
    return lines.join('\n');
  }
  const trimmed = source.replace(/\s+$/, '');
  return `${trimmed}\n\n${section}:\n${itemBlock}\n`;
}

/** Inserts an action pattern into `agents: <agentId>: may:` (creating the block if missing). */
function insertAgentCapability(source: string, agentId: string, pattern: string): string {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const quoted = quoteYaml(pattern);
  const agentsIdx = lines.findIndex((line) => line.trim() === 'agents:');
  if (agentsIdx === -1) {
    const trimmed = source.replace(/\s+$/, '');
    return `${trimmed}\n\nagents:\n  ${agentId}:\n    may:\n      - ${quoted}\n`;
  }
  let endAgents = lines.length;
  for (let i = agentsIdx + 1; i < lines.length; i++) {
    const l = lines[i] ?? '';
    if (l.trim() !== '' && !l.startsWith(' ') && !l.startsWith('#')) {
      endAgents = i;
      break;
    }
  }
  const agentHeader = `  ${agentId}:`;
  const agentIdx = lines.findIndex((l, i) => i > agentsIdx && i < endAgents && l.trimEnd() === agentHeader);
  if (agentIdx === -1) {
    lines.splice(endAgents, 0, `  ${agentId}:`, '    may:', `      - ${quoted}`);
    return lines.join('\n');
  }
  let endAgent = endAgents;
  for (let i = agentIdx + 1; i < endAgents; i++) {
    const l = lines[i] ?? '';
    if (l.trim() !== '' && !l.startsWith('    ') && !l.startsWith('  #')) {
      endAgent = i;
      break;
    }
  }
  for (let i = agentIdx + 1; i < endAgent; i++) {
    const line = lines[i] ?? '';
    const inlineMatch = /^(\s*may:\s*)\[(.*)\]\s*$/.exec(line);
    if (inlineMatch) {
      const prefix = inlineMatch[1] ?? '    may: ';
      const inner = (inlineMatch[2] ?? '').trim();
      lines[i] = inner ? `${prefix}[${inner}, ${quoted}]` : `${prefix}[${quoted}]`;
      return lines.join('\n');
    }
    if (line.trim() === 'may:') {
      lines.splice(i + 1, 0, `      - ${quoted}`);
      return lines.join('\n');
    }
  }
  lines.splice(endAgent, 0, '    may:', `      - ${quoted}`);
  return lines.join('\n');
}

function GuidedHelpers({
  onInsert,
}: {
  onInsert: (transform: (current: string) => string, defaultSummary: string) => void;
}) {
  const [helper, setHelper] = useState<'rule' | 'capability' | 'budget'>('rule');
  const [match, setMatch] = useState('');
  const [agent, setAgent] = useState('');
  const [tier, setTier] = useState<RiskTier>('T2');
  const [decision, setDecision] = useState<'' | 'allow' | 'queue' | 'deny'>('');
  const [reason, setReason] = useState('');
  const [max, setMax] = useState('20');
  const [per, setPer] = useState<'hour' | 'day'>('day');
  const [onExceed, setOnExceed] = useState<'queue' | 'deny'>('queue');

  function applyHelper() {
    const cleanedMatch = match.trim();
    const cleanedAgent = agent.trim();
    const cleanedReason = reason.trim();

    if (helper === 'rule') {
      if (!cleanedMatch || !cleanedReason) return;
      const lines = [`  - match: ${quoteYaml(cleanedMatch)}`];
      if (cleanedAgent) lines.push(`    agent: ${quoteYaml(cleanedAgent)}`);
      lines.push(`    tier: ${tier}`);
      if (decision) lines.push(`    decision: ${decision}`);
      lines.push(`    reason: ${quoteYaml(cleanedReason)}`);
      onInsert(
        (src) => insertIntoTopList(src, 'rules', lines.join('\n')),
        `Add ${tier} rule for ${cleanedMatch}${cleanedAgent ? ` (${cleanedAgent})` : ''}`,
      );
      setMatch('');
      setAgent('');
      setReason('');
      setDecision('');
    } else if (helper === 'capability') {
      if (!cleanedAgent || !cleanedMatch) return;
      onInsert(
        (src) => insertAgentCapability(src, cleanedAgent, cleanedMatch),
        `Grant ${cleanedAgent} capability to propose ${cleanedMatch}`,
      );
      setMatch('');
    } else {
      if (!cleanedMatch || !cleanedReason) return;
      const block = [
        `  - match: ${quoteYaml(cleanedMatch)}`,
        `    max: ${Number(max) || 10}`,
        `    per: ${per}`,
        ...(onExceed === 'deny' ? ['    onExceed: deny'] : []),
        `    reason: ${quoteYaml(cleanedReason)}`,
      ].join('\n');
      onInsert(
        (src) => insertIntoTopList(src, 'budgets', block),
        `Add budget of ${max} per ${per} for ${cleanedMatch}`,
      );
      setMatch('');
      setReason('');
    }
  }

  return (
    <Disclosure title="Guided helpers: insert a rule, capability, or budget">
      <div className="stack">
        <div className="row">
          <button type="button" className={helper === 'rule' ? 'button small primary' : 'button small'} onClick={() => setHelper('rule')}>
            Add rule
          </button>
          <button
            type="button"
            className={helper === 'capability' ? 'button small primary' : 'button small'}
            onClick={() => setHelper('capability')}
          >
            Grant agent capability
          </button>
          <button type="button" className={helper === 'budget' ? 'button small primary' : 'button small'} onClick={() => setHelper('budget')}>
            Add action budget
          </button>
        </div>

        {helper === 'rule' && (
          <div className="stack-sm">
            <div className="field-row">
              <label className="field">
                <span className="field-label">Action type pattern</span>
                <input value={match} onChange={(e) => setMatch(e.target.value)} placeholder="e.g. mail.send or git.*" className="mono" />
              </label>
              <label className="field">
                <span className="field-label">Only for agent (optional)</span>
                <input value={agent} onChange={(e) => setAgent(e.target.value)} placeholder="e.g. coder" className="mono" />
              </label>
              <label className="field">
                <span className="field-label">Risk tier</span>
                <select value={tier} onChange={(e) => setTier(e.target.value as RiskTier)}>
                  {RISK_TIERS.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">Decision override</span>
                <select value={decision} onChange={(e) => setDecision(e.target.value as '' | 'allow' | 'queue' | 'deny')}>
                  <option value="">Use tier default</option>
                  <option value="allow">allow</option>
                  <option value="queue">queue</option>
                  <option value="deny">deny</option>
                </select>
              </label>
            </div>
            <label className="field">
              <span className="field-label">Reason</span>
              <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why this rule applies" />
            </label>
            <div>
              <button type="button" className="button small" disabled={!match.trim() || !reason.trim()} onClick={applyHelper}>
                <PlusIcon size={13} /> Insert rule at top of rules
              </button>
            </div>
          </div>
        )}

        {helper === 'capability' && (
          <div className="stack-sm">
            <div className="field-row">
              <label className="field">
                <span className="field-label">Agent ID</span>
                <input value={agent} onChange={(e) => setAgent(e.target.value)} placeholder="e.g. reviewer" className="mono" />
              </label>
              <label className="field">
                <span className="field-label">Action type pattern</span>
                <input value={match} onChange={(e) => setMatch(e.target.value)} placeholder="e.g. git.comment or mail.*" className="mono" />
              </label>
            </div>
            <div>
              <button type="button" className="button small" disabled={!agent.trim() || !match.trim()} onClick={applyHelper}>
                <PlusIcon size={13} /> Insert capability
              </button>
            </div>
          </div>
        )}

        {helper === 'budget' && (
          <div className="stack-sm">
            <div className="field-row">
              <label className="field">
                <span className="field-label">Action type pattern</span>
                <input value={match} onChange={(e) => setMatch(e.target.value)} placeholder="e.g. mail.send" className="mono" />
              </label>
              <label className="field">
                <span className="field-label">Max actions</span>
                <input type="number" min={1} value={max} onChange={(e) => setMax(e.target.value)} />
              </label>
              <label className="field">
                <span className="field-label">Period</span>
                <select value={per} onChange={(e) => setPer(e.target.value as 'hour' | 'day')}>
                  <option value="hour">per hour</option>
                  <option value="day">per day</option>
                </select>
              </label>
              <label className="field">
                <span className="field-label">When exceeded</span>
                <select value={onExceed} onChange={(e) => setOnExceed(e.target.value as 'queue' | 'deny')}>
                  <option value="queue">Queue for human</option>
                  <option value="deny">Reject</option>
                </select>
              </label>
            </div>
            <label className="field">
              <span className="field-label">Reason</span>
              <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why this rate limit exists" />
            </label>
            <div>
              <button type="button" className="button small" disabled={!match.trim() || !reason.trim()} onClick={applyHelper}>
                <PlusIcon size={13} /> Insert budget
              </button>
            </div>
          </div>
        )}
      </div>
    </Disclosure>
  );
}

/**
 * An editor for a new policy version (ADR 0019): guided YAML helpers plus full YAML source,
 * with a live diff shown as it is edited. Submitting creates a T3 action for another person to approve.
 */
export function ProposeChangeForm({
  onCancel,
  propose,
}: {
  onCancel: () => void;
  propose: (source: string, summary: string) => Promise<Action>;
}) {
  const active = useResource('policy-active-source', async () => {
    const [newest] = await api.policyVersions();
    return newest ? api.policyVersion(newest.seq) : null;
  });
  const [source, setSource] = useState<string | null>(null);
  const [summary, setSummary] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (active.error) return <ErrorNote error={active.error} />;
  if (active.data === undefined) return <p className="muted">Loading…</p>;
  if (active.data === null) return <p className="hint">No policy is active yet.</p>;
  const base = active.data;
  const text = source ?? base.source;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const action = await propose(text, summary.trim());
      window.location.hash = `#/cases/${action.caseId}`;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <form className="policy-change-form" onSubmit={submit}>
      <label className="field">
        <span className="field-label">What changes and why</span>
        <input
          id="policy-summary"
          value={summary}
          onChange={(event) => setSummary(event.target.value)}
          placeholder="Describe the change for the approver reviewing this T3 proposal"
          required
          maxLength={2000}
          disabled={busy}
        />
      </label>

      <GuidedHelpers
        onInsert={(transform, defaultSummary) => {
          setSource(transform(text));
          if (!summary.trim()) setSummary(defaultSummary);
        }}
      />

      <label className="field">
        <span className="field-label">
          New policy YAML, based on version {base.seq} <code className="policy-version">{base.version}</code>
        </span>
        <textarea
          id="policy-source"
          className="code-text"
          rows={18}
          wrap="off"
          spellCheck={false}
          value={text}
          onChange={(event) => setSource(event.target.value)}
          disabled={busy}
        />
      </label>

      <PolicyDiff before={base.source} after={text} label={`Compared with version ${base.seq}`} />

      <div className="decision-buttons">
        <button type="submit" className="button primary" disabled={busy || text === base.source || summary.trim() === ''}>
          {busy ? 'Proposing…' : 'Propose change (T3)'}
        </button>
        <button type="button" className="button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
      {error && (
        <p className="error-note" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
