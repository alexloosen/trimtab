import type { GuardrailAction } from '@trimtab/core';
import type { PolicyGuardrails } from '@trimtab/policy';
import { DEFAULT_POLICY_GUARDRAILS } from '@trimtab/policy/codec';

export function PolicyScanning({ value = DEFAULT_POLICY_GUARDRAILS, onChange, disabled }: {
  value?: PolicyGuardrails;
  onChange: (config: PolicyGuardrails) => void;
  disabled: boolean;
}) {
  return (
    <section className="card card-pad stack">
      <h3>Scan outbound payloads</h3>
      <p>Each matching proposal is scanned before execution. A single finding triggers the selected response.</p>
      {(['secrets', 'pii'] as const).map(key => (
        <label className="field" key={key}>
          <span>{key === 'secrets' ? 'Secrets and credentials' : 'Personal information'}</span>
          <select disabled={disabled} value={value[key]} onChange={event => onChange({ ...value, [key]: event.target.value as GuardrailAction })}>
            <option value="deny">Deny and redact</option>
            <option value="escalate">Require critical review (T3)</option>
            <option value="off">Do not scan</option>
          </select>
        </label>
      ))}
      <label className="field">
        <span>Action patterns, one per line</span>
        <textarea disabled={disabled} rows={3} value={value.match.join('\n')}
          onChange={event => onChange({ ...value, match: event.target.value ? event.target.value.split('\n') : [] })} />
        <span className="field-help">Leave empty for the default outbound actions and all n8n webhooks.</span>
      </label>
      <p>Custom patterns are preserved. Edit them in Raw YAML.</p>
      {value.customPatterns.map(item => <p key={item.name}>{item.name} · {item.kind} · <code>{item.pattern}</code></p>)}
    </section>
  );
}
