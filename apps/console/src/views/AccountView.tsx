import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { ContactForm } from '../components/ContactForm.tsx';
import { ChatLinks } from '../components/ChatLinks.tsx';
import { ErrorNote, PageHeader } from '../components/page.tsx';
import { useResource } from '../lib/resource.ts';
import { useSession } from '../lib/session.ts';

const MIN_PASSWORD_LENGTH = 12;

/** The logged-in user's own account: who they are, where they get mail and changing their password. */
export function AccountView() {
  const { user, tenant, gateway } = useSession();
  const account = useResource('account', api.session);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [state, setState] = useState<{ busy: boolean; error: string | null; done: boolean }>({ busy: false, error: null, done: false });

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (next !== repeat) {
      setState({ busy: false, error: 'The new passwords do not match.', done: false });
      return;
    }
    setState({ busy: true, error: null, done: false });
    try {
      await api.changePassword(current, next);
      setCurrent('');
      setNext('');
      setRepeat('');
      setState({ busy: false, error: null, done: true });
    } catch (e) {
      setState({ busy: false, error: e instanceof Error ? e.message : String(e), done: false });
    }
  }

  return (
    <>
      <PageHeader title="Account">
        <span className="muted">
          {user.displayName} · <code>{user.id}</code> · {user.role} in {tenant.name}
        </span>
      </PageHeader>
      <section className="section">
        <h2>My contact preferences</h2>
        <p>These preferences affect only your account in {tenant.name}.</p>
        {account.error && <ErrorNote error={account.error} />}
        {/* The session's copy of the user predates any change made here, so read the current one. */}
        {account.data && <ContactForm user={account.data.user} onSave={api.setOwnContact} />}
      </section>
      <ChatLinks />
      {gateway ? <p>Sign-in and password changes are managed by your identity provider.</p> : <section className="section">
        <h2>Change password</h2>
        <form className="card form-card" onSubmit={submit}>
          <label className="field">
            <span>Current password</span>
            <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
          </label>
          <label className="field">
            <span>New password (at least {MIN_PASSWORD_LENGTH} characters)</span>
            <input
              type="password"
              autoComplete="new-password"
              minLength={MIN_PASSWORD_LENGTH}
              value={next}
              onChange={(e) => setNext(e.target.value)}
              required
            />
          </label>
          <label className="field">
            <span>Repeat new password</span>
            <input type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} required />
          </label>
          {state.error && (
            <p className="error-note" role="alert">
              {state.error}
            </p>
          )}
          {state.done && <p className="hint">Password changed. Your other sessions have been logged out.</p>}
          <div className="row">
            <button type="submit" className="button primary" disabled={state.busy}>
              {state.busy ? 'Saving…' : 'Change password'}
            </button>
          </div>
        </form>
      </section>}
    </>
  );
}
