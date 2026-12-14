import type { AgentRuntime, RuntimeProviderConfigView, TenantConfigOverview } from '@trimtab/core';
import { useState, type FormEvent } from 'react';
import { api } from '../../api.ts';
import { ErrorNote } from '../../components/page.tsx';
import { CpuIcon, KeyIcon } from '../../components/ui/Icons.tsx';
import { StatusPill, Switch, type PillTone } from '../../components/ui/Primitives.tsx';
import { useToast } from '../../components/ui/Toast.tsx';

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

function providerStatus(provider: RuntimeProviderConfigView, isolated: boolean): { tone: PillTone; label: string } {
  if (!provider.enabled) return { tone: 'off', label: 'Disabled' };
  if (isolated) return provider.available && provider.access === 'gateway'
    ? { tone: 'connected', label: 'Isolated model proxy' }
    : { tone: 'warning', label: 'Unavailable in isolation' };
  if (provider.available) {
    if (provider.access === 'api-key') return { tone: 'connected', label: 'Ready (API key)' };
    if (provider.access === 'login') return { tone: 'connected', label: 'Ready (Server login)' };
    if (provider.access === 'cloud') return { tone: 'connected', label: 'Ready (Cloud)' };
    return { tone: 'connected', label: 'Ready' };
  }
  return { tone: 'warning', label: 'API key needed' };
}

function sourceLabel(source: RuntimeProviderConfigView['apiKeySource']): string {
  if (source === 'console') return 'Stored in console (encrypted)';
  if (source === 'env') return 'Provided by server environment';
  return 'Not set';
}

function RuntimeCard({
  provider,
  isolated,
  enabledList,
  secretsEnabled,
  onUpdated,
}: {
  provider: RuntimeProviderConfigView;
  isolated: boolean;
  enabledList: AgentRuntime[];
  secretsEnabled: boolean;
  onUpdated: (next: TenantConfigOverview) => void;
}) {
  const toast = useToast();
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const status = providerStatus(provider, isolated);

  async function toggleEnabled(nextOn: boolean) {
    setBusy(true);
    setError(null);
    const nextList = nextOn
      ? Array.from(new Set([...enabledList, provider.id]))
      : enabledList.filter((id) => id !== provider.id);
    try {
      const updated = await api.updateRuntimesConfig({ enabled: nextList });
      onUpdated(updated);
      toast.success(nextOn ? `${provider.name} enabled.` : `${provider.name} disabled.`);
    } catch (err) {
      setError(toError(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveKey(event: FormEvent) {
    event.preventDefault();
    if (!apiKey.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await api.updateRuntimesConfig({ apiKeys: { [provider.id]: apiKey.trim() } });
      onUpdated(updated);
      setApiKey('');
      toast.success(`${provider.name} API key saved.`);
    } catch (err) {
      setError(toError(err));
    } finally {
      setBusy(false);
    }
  }

  async function removeKey() {
    setBusy(true);
    setError(null);
    try {
      const updated = await api.updateRuntimesConfig({ apiKeys: { [provider.id]: null } });
      onUpdated(updated);
      toast.info(`${provider.name} API key removed.`);
    } catch (err) {
      setError(toError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card integration-card">
      <div className="integration-card-head">
        <div className="integration-title-wrap">
          <span className="integration-icon">
            <CpuIcon size={18} />
          </span>
          <div>
            <h3>{provider.name}</h3>
            <span className="muted small mono">{provider.id}</span>
          </div>
        </div>
        <StatusPill tone={status.tone} label={status.label} />
      </div>

      <div className="integration-meta">
        <p>During runs, {provider.name} and its model provider can receive the task, role instructions, case context,
          context packs, source code and tool results. Check the configured endpoint and its retention terms before enabling.</p>
        <Switch
          checked={provider.enabled}
          onChange={toggleEnabled}
          disabled={busy}
          label={`Enable ${provider.name}`}
          description={provider.enabled ? 'Available for managed agent runs.' : 'Will not be launched by Trimtab.'}
        />

        <dl className="facts" style={{ marginTop: 6 }}>
          <div>
            <dt>{isolated ? 'Credentials' : 'API key'}</dt>
            <dd>{isolated ? 'Managed by the installation' : sourceLabel(provider.apiKeySource)}</dd>
          </div>
          <div>
            <dt>CLI command</dt>
            <dd className="mono">{provider.command}</dd>
          </div>
        </dl>
      </div>

      {!isolated && <form className="stack-sm" onSubmit={saveKey}>
        <label className="field">
          <span className="field-label">
            <KeyIcon size={12} /> {provider.hasApiKey ? 'Replace API key' : 'Set API key'}
          </span>
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={secretsEnabled ? 'Paste API key…' : 'Set TRIMTAB_SECRET_KEY on server'}
              disabled={busy || !secretsEnabled}
              autoComplete="new-password"
              style={{ flex: 1, minWidth: 0 }}
            />
            <button type="submit" className="button small primary" disabled={busy || !secretsEnabled || !apiKey.trim()}>
              Save
            </button>
          </div>
        </label>
      </form>}
      {provider.apiKeySource === 'console' && (
        <div>
          <button type="button" className="button small ghost" disabled={busy} onClick={removeKey}>
            Remove stored key
          </button>
        </div>
      )}

      {error && <ErrorNote error={error} />}
    </div>
  );
}

export function RuntimesTab({
  config,
  onUpdated,
}: {
  config: TenantConfigOverview;
  onUpdated: (next: TenantConfigOverview) => void;
}) {
  const toast = useToast();
  const [concurrency, setConcurrency] = useState(String(config.runtimes.limits.concurrency));
  const [timeoutMinutes, setTimeoutMinutes] = useState(String(config.runtimes.limits.timeoutMinutes));
  const [maxBudgetUsd, setMaxBudgetUsd] = useState(
    config.runtimes.limits.maxBudgetUsd === null ? '' : String(config.runtimes.limits.maxBudgetUsd),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  async function saveLimits(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const parsedConcurrency = Number(concurrency);
    const parsedTimeout = Number(timeoutMinutes);
    const parsedBudget = maxBudgetUsd.trim() === '' ? null : Number(maxBudgetUsd);
    try {
      const updated = await api.updateRuntimesConfig({
        limits: {
          concurrency: parsedConcurrency,
          timeoutMinutes: parsedTimeout,
          maxBudgetUsd: parsedBudget,
        },
      });
      onUpdated(updated);
      toast.success('Execution limits updated.');
    } catch (err) {
      setError(toError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <div className="card-pad card">
        <div className="row-between">
          <div>
            <h3>AI Runtimes</h3>
            <p className="muted small">
              Enable one or more runtimes if Trimtab should launch managed agent runs. External agents connecting over MCP or REST work without a runtime here.
            </p>
          </div>
          <a className="button small" href="#/agents">
            Assign models per agent →
          </a>
        </div>
      </div>

      {config.runtimes.isolated && (
        <p className="callout">All managed jobs run in isolated containers. The installation’s model proxy handles provider
          credentials. Jobs cannot use saved API keys or server logins. Check readiness before starting a job.</p>
      )}
      {!config.runtimes.isolated && !config.system.secretsEnabled && (
        <div className="callout warn">
          <strong>Encrypted secret storage is disabled.</strong> Set <code>TRIMTAB_SECRET_KEY</code> in the server environment to save API keys from the console.
        </div>
      )}

      <div className="card-grid">
        {config.runtimes.providers.map((provider) => (
          <RuntimeCard
            key={provider.id}
            provider={provider}
            isolated={!!config.runtimes.isolated}
            enabledList={config.runtimes.enabled}
            secretsEnabled={config.system.secretsEnabled}
            onUpdated={onUpdated}
          />
        ))}
      </div>

      <form className="card card-pad stack" onSubmit={saveLimits}>
        <div>
          <h3>Execution limits</h3>
          <p className="muted small">Safeguards applied to every managed agent run started by Trimtab.</p>
        </div>

        <div className="field-row">
          <label className="field">
            <span className="field-label">Max concurrent runs</span>
            <input
              type="number"
              min={1}
              max={20}
              step={1}
              value={concurrency}
              onChange={(e) => setConcurrency(e.target.value)}
              required
            />
            <span className="field-help">How many agent runs may execute in parallel.</span>
          </label>
          <label className="field">
            <span className="field-label">Timeout (minutes)</span>
            <input
              type="number"
              min={1}
              max={180}
              step={1}
              value={timeoutMinutes}
              onChange={(e) => setTimeoutMinutes(e.target.value)}
              required
            />
            <span className="field-help">Runs still active after this time are cancelled.</span>
          </label>
          <label className="field">
            <span className="field-label">Max budget per run (USD)</span>
            <input
              type="number"
              min={0.01}
              step="0.05"
              value={maxBudgetUsd}
              onChange={(e) => setMaxBudgetUsd(e.target.value)}
              placeholder="No limit"
            />
            <span className="field-help">Leave empty for no per-run USD cap.</span>
          </label>
        </div>

        {error && <ErrorNote error={error} />}

        <div className="row">
          <button type="submit" className="button primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save limits'}
          </button>
        </div>
      </form>
    </div>
  );
}
