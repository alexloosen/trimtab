import type { TenantConfigOverview } from '@trimtab/core';
import { useState, type FormEvent } from 'react';
import { api } from '../../api.ts';
import { ErrorNote } from '../../components/page.tsx';
import { KeyIcon, PlusIcon, ServerIcon, TrashIcon } from '../../components/ui/Icons.tsx';
import { ConfirmDialog } from '../../components/ui/Modal.tsx';
import { Disclosure, StatusPill } from '../../components/ui/Primitives.tsx';
import { useToast } from '../../components/ui/Toast.tsx';
import { ActorName, Time } from '../../components/values.tsx';

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

async function waitForServer(): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    try {
      const response = await fetch('/api/health');
      if (response.ok) return;
    } catch {
      // Server still restarting.
    }
  }
}

export function SystemTab({
  config,
  onUpdated,
}: {
  config: TenantConfigOverview;
  onUpdated: (next: TenantConfigOverview) => void;
}) {
  const toast = useToast();
  const [restartOpen, setRestartOpen] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [varName, setVarName] = useState('');
  const [varValue, setVarValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  async function performRestart() {
    setRestartOpen(false);
    setRestarting(true);
    setError(null);
    try {
      await api.restartServer();
      toast.info('Server restarting… waiting for it to come back.');
      await waitForServer();
      window.location.reload();
    } catch (err) {
      setRestarting(false);
      setError(toError(err));
    }
  }

  async function saveVariable(event: FormEvent) {
    event.preventDefault();
    const cleaned = varName.trim().toUpperCase();
    if (!cleaned || !varValue) return;
    setBusy(true);
    setError(null);
    try {
      await api.changeSettings([{ key: `var:${cleaned}`, value: varValue }]);
      const refreshed = await api.config();
      onUpdated(refreshed);
      setVarName('');
      setVarValue('');
      toast.success(`Variable \${${cleaned}} saved.`);
    } catch (err) {
      setError(toError(err));
    } finally {
      setBusy(false);
    }
  }

  async function removeVariable(name: string) {
    setBusy(true);
    setError(null);
    try {
      await api.changeSettings([{ key: `var:${name}`, value: null }]);
      const refreshed = await api.config();
      onUpdated(refreshed);
      toast.info(`Variable \${${name}} removed.`);
    } catch (err) {
      setError(toError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <div className="card card-pad stack">
        <div className="row-between">
          <div className="integration-title-wrap">
            <span className="integration-icon">
              <ServerIcon size={18} />
            </span>
            <div>
              <h3>Tenant &amp; Server Overview</h3>
              <span className="muted small">Read-only installation parameters controlled by the host environment.</span>
            </div>
          </div>
          <StatusPill
            tone={config.system.liveReload ? 'connected' : 'warning'}
            label={config.system.liveReload ? 'Live reload' : 'Restart required'}
          />
        </div>

        <dl className="facts">
          <div>
            <dt>Tenant</dt>
            <dd>
              <code>{config.system.tenantId}</code> {config.system.isDefaultTenant && <span className="badge">default</span>}
            </dd>
          </div>
          <div>
            <dt>Encrypted secret storage</dt>
            <dd>{config.system.secretsEnabled ? 'Enabled (AES-256-GCM)' : 'Disabled — set TRIMTAB_SECRET_KEY on the host'}</dd>
          </div>
          <div>
            <dt>Public URL</dt>
            <dd>{config.system.publicUrl ? <code>{config.system.publicUrl}</code> : <span className="muted">Not set</span>}</dd>
          </div>
          <div>
            <dt>Audit anchor interval</dt>
            <dd>{config.system.anchorMinutes > 0 ? `Every ${config.system.anchorMinutes} minutes` : 'Off'}</dd>
          </div>
          <div>
            <dt>Server started</dt>
            <dd>
              <Time iso={config.system.startedAt} />
            </dd>
          </div>
        </dl>
      </div>

      {config.system.restartable && (
        <div className="card card-pad stack">
          <div className="row-between">
            <div>
              <h3>Restart server</h3>
              <p className="muted small">
                A server restart affects every tenant on this installation. Tenant settings reload automatically. Restart the server only if you changed host-level environment variables or files.
              </p>
            </div>
            <button
              type="button"
              className="button danger"
              disabled={restarting}
              onClick={() => setRestartOpen(true)}
            >
              {restarting ? 'Restarting…' : 'Restart server'}
            </button>
          </div>
        </div>
      )}

      <Disclosure title="Advanced: File variables (${NAME})">
        <div className="stack">
          <p className="muted small">
            Encrypted values referenced via <code>{'${NAME}'}</code> inside YAML files such as <code>n8n.yaml</code>.
          </p>

          {!config.system.secretsEnabled && (
            <div className="callout warn">
              Set <code>TRIMTAB_SECRET_KEY</code> in the server environment to store encrypted file variables.
            </div>
          )}

          {config.variables.length === 0 ? (
            <p className="muted small">No file variables stored for this tenant.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Variable</th>
                    <th>Last updated</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {config.variables.map((variable) => (
                    <tr key={variable.name}>
                      <td>
                        <code>{`\${${variable.name}}`}</code>
                      </td>
                      <td className="muted small">
                        <ActorName actor={variable.changedBy} /> · <Time iso={variable.changedAt} />
                      </td>
                      <td className="text-right">
                        <button
                          type="button"
                          className="button small ghost"
                          disabled={busy}
                          onClick={() => removeVariable(variable.name)}
                        >
                          <TrashIcon size={14} /> Remove
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <form className="field-row" onSubmit={saveVariable}>
            <label className="field">
              <span className="field-label">Variable name</span>
              <input
                value={varName}
                onChange={(e) => setVarName(e.target.value)}
                placeholder="N8N_WEBHOOK_SECRET"
                className="mono"
                disabled={busy || !config.system.secretsEnabled}
                required
              />
            </label>
            <label className="field">
              <span className="field-label">
                <KeyIcon size={12} /> Secret value
              </span>
              <input
                type="password"
                value={varValue}
                onChange={(e) => setVarValue(e.target.value)}
                placeholder="Paste secret…"
                disabled={busy || !config.system.secretsEnabled}
                autoComplete="new-password"
                required
              />
            </label>
            <div className="field" style={{ justifyContent: 'flex-end' }}>
              <button
                type="submit"
                className="button primary"
                disabled={busy || !config.system.secretsEnabled || !varName.trim() || !varValue}
              >
                <PlusIcon size={14} /> Store variable
              </button>
            </div>
          </form>
        </div>
      </Disclosure>

      {error && <ErrorNote error={error} />}

      <ConfirmDialog
        open={restartOpen}
        title="Restart the Trimtab server?"
        message="This interrupts service for every tenant on this installation. Active requests and agent runs may stop. This page will reload automatically once it is back online."
        confirmLabel="Restart server"
        danger
        onConfirm={performRestart}
        onCancel={() => setRestartOpen(false)}
      />
    </div>
  );
}
