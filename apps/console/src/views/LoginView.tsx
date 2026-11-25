import type { User } from '@trimtab/core';
import { useState, type FormEvent } from 'react';
import { activeTenantId, api, type TenantRef } from '../api.ts';

/** The only page without a session. Each tenant has its own accounts (ADR 0022). */
export function LoginView({ onLogin }: { onLogin: (user: User, tenant: TenantRef) => void }) {
  const [tenant, setTenant] = useState(activeTenantId() === 'default' ? '' : activeTenantId());
  const [userId, setUserId] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const session = await api.login(tenant.trim().toLowerCase(), userId, password);
      onLogin(session.user, session.tenant);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPassword('');
      setBusy(false);
    }
  }

  return (
    <div className="login-page">
      <form className="card login-card" onSubmit={submit}>
        <div className="brand login-brand">
          <span className="brand-mark" aria-hidden="true" />
          Trimtab
        </div>
        <label className="field">
          <span>
            Tenant <span className="muted">(leave empty for the default one)</span>
          </span>
          <input autoComplete="organization" value={tenant} onChange={(e) => setTenant(e.target.value)} disabled={busy} />
        </label>
        <label className="field">
          <span>User id</span>
          <input autoComplete="username" autoFocus value={userId} onChange={(e) => setUserId(e.target.value)} required disabled={busy} />
        </label>
        <label className="field">
          <span>Password</span>
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            disabled={busy}
          />
        </label>
        {error && (
          <p className="error-note" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? 'Logging in…' : 'Log in'}
        </button>
        <p className="muted small">
          No account yet? An admin creates one; the first admin is set up with <code>npm run trimtab -- user add</code>.
        </p>
      </form>
    </div>
  );
}
