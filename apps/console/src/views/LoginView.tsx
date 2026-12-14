import type { User } from '@trimtab/core';
import { useEffect, useState, type FormEvent } from 'react';
import { activeTenantId, api, type TenantRef } from '../api.ts';

type OnLogin = (user: User, tenant: TenantRef, method: 'setup' | 'gateway' | 'password') => void;

/**
 * A fresh installation (ADR 0030): whoever runs the server reads the setup code from the file the
 * server's log names, and creates the first admin with it.
 */
function FirstAdminForm({ onLogin }: { onLogin: OnLogin }) {
  const [setupCode, setSetupCode] = useState('');
  const [id, setId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [repeated, setRepeated] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (password !== repeated) {
      setError('The passwords differ.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const session = await api.createFirstAdmin({ setupCode: setupCode.trim(), id: id.trim().toLowerCase(), displayName: displayName.trim(), password });
      onLogin(session.user, session.tenant, 'setup');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <form className="card login-card" onSubmit={submit}>
      <div className="brand login-brand">
        <span className="brand-mark" aria-hidden="true" />
        Trimtab
      </div>
      <h1 className="login-title">Create the first admin</h1>
      <p className="muted small">
        Nobody has an account yet. The server wrote a one-time setup code to a file when it started; its log says where (by default{' '}
        <code>data/setup-code.txt</code>).
      </p>
      <label className="field">
        <span>Setup code</span>
        <input autoComplete="off" autoFocus value={setupCode} onChange={(e) => setSetupCode(e.target.value)} required disabled={busy} />
      </label>
      <label className="field">
        <span>User id</span>
        <input autoComplete="username" value={id} onChange={(e) => setId(e.target.value)} pattern="[a-z0-9][a-z0-9._\-]*" required disabled={busy} />
      </label>
      <label className="field">
        <span>Name</span>
        <input autoComplete="name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} required disabled={busy} />
      </label>
      <label className="field">
        <span>
          Password <span className="muted">(at least 12 characters)</span>
        </span>
        <input
          type="password"
          autoComplete="new-password"
          minLength={12}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          disabled={busy}
        />
      </label>
      <label className="field">
        <span>Password again</span>
        <input type="password" autoComplete="new-password" value={repeated} onChange={(e) => setRepeated(e.target.value)} required disabled={busy} />
      </label>
      {error && (
        <p className="error-note" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="button primary" disabled={busy}>
        {busy ? 'Creating…' : 'Create admin and log in'}
      </button>
    </form>
  );
}

function LoginForm({ onLogin, gateway }: { onLogin: OnLogin; gateway: boolean }) {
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
      const session = gateway ? await api.gatewayLogin(tenant.trim().toLowerCase()) : await api.login(tenant.trim().toLowerCase(), userId, password);
      onLogin(session.user, session.tenant, gateway ? 'gateway' : 'password');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPassword('');
      setBusy(false);
    }
  }

  return (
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
      {gateway ? <p>Continue with your organization's sign-in and MFA.</p> : <>
      <label className="field">
        <span>User id</span>
        <input autoComplete="username" autoFocus value={userId} onChange={(e) => setUserId(e.target.value)} required disabled={busy} />
      </label>
      <label className="field">
        <span>Password</span>
        <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required disabled={busy} />
      </label>
      </>}
      {error && (
        <p className="error-note" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="button primary" disabled={busy}>
        {busy ? 'Logging in…' : 'Log in'}
      </button>
      <p className="muted small">No account yet? An admin creates one for you.</p>
    </form>
  );
}

/** The only page without a session. Each tenant has its own accounts (ADR 0022). */
export function LoginView({ onLogin }: { onLogin: OnLogin }) {
  const [gateway, setGateway] = useState(false);
  const [firstAdmin, setFirstAdmin] = useState(false);
  useEffect(() => {
    // A failed check just shows the login; it only helps fresh installations.
    api.firstAdminNeeded().then(
      ({ needed, gateway }) => { setFirstAdmin(needed); setGateway(Boolean(gateway)); },
      () => undefined,
    );
  }, []);
  return <div className="login-page">{firstAdmin ? <FirstAdminForm onLogin={onLogin} /> : <LoginForm onLogin={onLogin} gateway={gateway} />}</div>;
}
