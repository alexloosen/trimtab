import type { JsonObject, PermissionCheck, PolicyActionTypeInfo, PolicyCatalogView } from '@trimtab/core';
import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { useResource } from '../lib/resource.ts';
import type { PolicyRoute } from '../lib/router.ts';
import { ErrorNote } from './page.tsx';

const outcomes = {
  allow: 'Normally runs automatically',
  queue: 'Requires human approval',
  deny: 'Denied by policy',
};

function fieldType(spec: PolicyActionTypeInfo, name: string) {
  const fields = spec.targetSchema.properties;
  if (!fields || typeof fields !== 'object') return undefined;
  const field: unknown = Object.getOwnPropertyDescriptor(fields, name)?.value;
  return field && typeof field === 'object' && 'type' in field ? field.type : undefined;
}

function readTarget(spec: PolicyActionTypeInfo, form: FormData): JsonObject {
  if (!spec.targetFields.length && spec.targetSchema.additionalProperties !== false) {
    const value = JSON.parse(String(form.get('target') || '{}'));
    if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('Enter a JSON object for the target.');
    return value;
  }
  const target: JsonObject = {};
  for (const name of spec.targetFields) {
    const text = String(form.get(name) ?? '');
    if (!text) continue;
    const type = fieldType(spec, name);
    if (type === 'string') target[name] = text;
    else {
      try {
        target[name] = JSON.parse(text);
      } catch {
        throw new Error(`Enter a valid JSON value for ${name}.`);
      }
    }
  }
  return target;
}

export function PermissionChecker({ catalog, route, version }: {
  catalog?: PolicyCatalogView;
  route: PolicyRoute;
  version: string;
}) {
  const agents = useResource('permission-agents', api.agents);
  const [agent, setAgent] = useState(route.agentId ?? '');
  const [type, setType] = useState(route.actionType ?? '');
  const [result, setResult] = useState<PermissionCheck>();
  const [error, setError] = useState<Error>();
  const [busy, setBusy] = useState(false);
  const spec = catalog?.actionTypes.find(action => action.type === type);
  const knownAgent = agents.data?.some(item => item.id === agent);
  if (agents.error) return <ErrorNote error={agents.error} />;
  if (!agents.data || !catalog) return <p>Loading available agents and actions…</p>;
  if (!agents.data.length) return <p>No agents registered. <a href="#/agents">View agents</a></p>;

  function clear() {
    setResult(undefined);
    setError(undefined);
  }

  async function check(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!knownAgent || !spec || busy) return;
    clear();
    setBusy(true);
    try {
      const target = readTarget(spec, new FormData(event.currentTarget));
      const answer = await api.checkPermission(agent, type, target);
      if (answer.evaluation.policyVersion !== version) throw new Error('Policy changed. Refresh and check again.');
      setResult(answer);
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card card-pad stack" onChange={clear} onSubmit={check}>
      <p>Read-only check. No action will be proposed or sent. Use sample targets without sensitive data.</p>
      <label className="field">
        <span>Agent</span>
        <select required disabled={busy} value={knownAgent ? agent : ''} onChange={e => setAgent(e.target.value)}>
          <option value="">Choose an agent</option>
          {agents.data.map(a => <option key={a.id} value={a.id}>{a.id}{a.status === 'paused' ? ' (paused)' : ''}</option>)}
        </select>
      </label>
      <label className="field">
        <span>Action</span>
        <select required disabled={busy} value={spec ? type : ''} onChange={e => setType(e.target.value)}>
          <option value="">Choose an action</option>
          {catalog.actionTypes.map(a => <option key={a.type} value={a.type}>{a.type}</option>)}
        </select>
      </label>
      {spec && <p className="muted small">{spec.description}</p>}
      {spec?.targetFields.map(name => {
        const required = Array.isArray(spec.targetSchema.required) && spec.targetSchema.required.includes(name);
        const kind = fieldType(spec, name);
        return (
          <label className="field" key={type + ':' + name}>
            <span>{name}{!required && ' (optional)'}</span>
            <input name={name} disabled={busy} required={required}
              placeholder={kind === 'string' ? undefined : `Enter ${String(kind ?? 'a value')} as JSON`} />
          </label>
        );
      })}
      {spec && !spec.targetFields.length && spec.targetSchema.additionalProperties !== false && (
        <label className="field"><span>Target (JSON object)</span><textarea key={type} name="target" disabled={busy} defaultValue="{}" /></label>
      )}
      <div><button className="button primary" disabled={busy || !knownAgent || !spec}>{busy ? 'Checking…' : 'Check permission'}</button></div>
      {error && <ErrorNote error={error} />}
      {result && <Answer result={result} />}
    </form>
  );
}

function Answer({ result }: { result: PermissionCheck }) {
  const { evaluation, scope, limits, missing, holds, shadow, simulated, connectorId, payloadScan } = result;
  return (
    <section className="stack-sm" aria-live="polite">
      <h2>{outcomes[evaluation.decision]}</h2>
      <p>{evaluation.reason}</p>
      {evaluation.limitedBy !== 'capability' && <p>May propose · {scope}</p>}
      <p>First match · <code>{evaluation.rule}</code> · {evaluation.tier}</p>
      {holds.map(hold => <p className="callout warn" key={hold}>{hold}</p>)}
      {shadow && <p className="callout warn">Live Shadow Mode may bypass a denial, approval or repeat breaker.</p>}
      <p><strong>{simulated ? 'Simulated effect' : 'Real connector configured'}</strong> · {connectorId}. Execution and availability are unverified.</p>
      {payloadScan && <p>Payload inspection may block or escalate a real proposal.</p>}
      {missing.length > 0 && <div className="callout warn">
        <strong>Incomplete check</strong>
        <ul>{missing.map((message, index) => <li key={index}>{message}</li>)}</ul>
      </div>}
      {limits.length > 0 && (
        <details>
          <summary>Applicable limits ({limits.length})</summary>
          {limits.map((limit, index) => <p key={index}>
            {limit.match} · {limit.used} of {limit.max} per {limit.per} used.
            {' '}{limit.onExceed === 'deny' ? 'Denied' : 'Requires approval'} beyond the limit.
          </p>)}
        </details>
      )}
    </section>
  );
}
