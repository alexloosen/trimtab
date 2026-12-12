import { useState } from 'react';
import { api } from '../../api.ts';
import { ErrorNote } from '../../components/page.tsx';
import { useResource } from '../../lib/resource.ts';

export type EventCatalog = Awaited<ReturnType<typeof api.pipelineCatalog>>;

export function EventPreview({ events, repos }: { events: EventCatalog; repos: string[] }) {
  const [name, setName] = useState('action.queued');
  const [attributes, setAttributes] = useState<Record<string, string>>({ type: 'plan.propose' });
  const [repo, setRepo] = useState(repos[0]);
  const [sample, setSample] = useState<{ name: string; attributes: Record<string, string | boolean>; repo?: string }>();
  const result = useResource(JSON.stringify(sample) ?? 'no-preview',
    () => sample ? api.previewPipeline(sample.name, sample.attributes, sample.repo) : Promise.resolve([]));
  return (
    <details className="card card-pad">
      <summary>Preview an event</summary>
      <p>Tests the loaded rules in order. This starts no runs and creates no proposals.</p>
      <form className="stack-sm" onSubmit={event => {
        event.preventDefault();
        const values = Object.fromEntries(Object.entries(attributes).map(([field, value]) =>
          [field, events[name]?.[field] === 'boolean' ? value === 'true' : value]));
        setSample({ name, attributes: values, repo });
        result.reload();
      }}>
        <label className="field">Sample event
          <select value={name} onChange={event => { setName(event.target.value); setAttributes({}); setSample(undefined); }}>
            {Object.keys(events).map(key => <option key={key}>{key}</option>)}
          </select>
        </label>
        {repos.length > 0 && <label className="field">Repository for guideline versions
          <select value={repo} onChange={event => { setRepo(event.target.value); setSample(undefined); }}>
            {repos.map(value => <option key={value}>{value}</option>)}
          </select>
        </label>}
        {Object.entries(events[name] ?? {}).map(([key, kind]) => (
          <label className="field" key={key}>{key}
            <input value={attributes[key] ?? ''} placeholder={kind === 'boolean' ? 'true or false' : key}
              pattern={kind === 'boolean' ? 'true|false' : undefined}
              onChange={event => {
                const value = event.target.value;
                const next = { ...attributes };
                if (value) next[key] = value;
                else delete next[key];
                setAttributes(next);
                setSample(undefined);
              }} />
          </label>
        ))}
        <button type="submit" className="button">Preview matches</button>
      </form>
      {sample && result.error && <ErrorNote error={result.error} />}
      {sample && !result.loading && !result.error && result.data && (
        result.data.length ? <ol>{result.data.map(match => (
          <li key={match.rule}>
            {match.rule} → {match.action ?? 'run'} · {match.agent}{match.disabled && ' (unavailable)'}
            {match.context.map(pack => <p key={pack.name}>{pack.name} v{pack.version} · {pack.sha256.slice(0, 8)}</p>)}
          </li>
        ))}</ol> : <p>No matching rules.</p>
      )}
    </details>
  );
}
