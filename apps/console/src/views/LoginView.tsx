import type { User } from '@trimtab/core';
import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';

/** The only page without a session. */
export function LoginView({ onLogin }: { onLogin: (user: User) => void }) {
  const [userId, setUserId] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { user } = await api.login(userId, password);
      onLogin(user);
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
