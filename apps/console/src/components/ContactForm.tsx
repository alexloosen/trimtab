import type { User } from '@trimtab/core';
import { useState, type FormEvent } from 'react';

export interface Contact {
  email: string | null;
  notifyByEmail: boolean;
  slackUserId?: string | null;
  teamsUserId?: string | null;
}

/**
 * Where a person is reached and whether queued actions are mailed to them (ADR 0011), plus verified
 * Slack / Microsoft Teams user IDs for interactive T2 chat approvals (Phase 9.2).
 */
export function ContactForm({ user, onSave, onSaved }: { user: User; onSave: (contact: Contact) => Promise<User>; onSaved?: (user: User) => void }) {
  const [email, setEmail] = useState(user.email ?? '');
  const [notify, setNotify] = useState(user.notifyByEmail);
  const [slackUserId, setSlackUserId] = useState(user.slackUserId ?? '');
  const [teamsUserId, setTeamsUserId] = useState(user.teamsUserId ?? '');
  const [state, setState] = useState<{ busy: boolean; error: string | null; done: boolean }>({ busy: false, error: null, done: false });
  const hasEmail = email.trim() !== '';

  async function submit(event: FormEvent) {
    event.preventDefault();
    setState({ busy: true, error: null, done: false });
    try {
      const saved = await onSave({
        email: hasEmail ? email.trim() : null,
        notifyByEmail: notify && hasEmail,
        slackUserId: slackUserId.trim() || null,
        teamsUserId: teamsUserId.trim() || null,
      });
      setEmail(saved.email ?? '');
      setNotify(saved.notifyByEmail);
      setSlackUserId(saved.slackUserId ?? '');
      setTeamsUserId(saved.teamsUserId ?? '');
      setState({ busy: false, error: null, done: true });
      onSaved?.(saved);
    } catch (e) {
      setState({ busy: false, error: e instanceof Error ? e.message : String(e), done: false });
    }
  }

  return (
    <form className="card form-card" onSubmit={submit}>
      <label className="field">
        <span>Email address</span>
        <input
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="jane@example.com"
          disabled={state.busy}
        />
      </label>
      <label className="check">
        <input type="checkbox" checked={notify && hasEmail} disabled={state.busy || !hasEmail} onChange={(e) => setNotify(e.target.checked)} />
        <span>Send a mail when an action waits for approval (T2 actions can then be approved or rejected by replying) and when an agent opened a pull request.</span>
      </label>
      <div className="field-row">
        <label className="field">
          <span>Slack user ID (optional)</span>
          <input
            value={slackUserId}
            onChange={(e) => setSlackUserId(e.target.value)}
            placeholder="U01234567"
            disabled={state.busy}
          />
          <span className="hint">Maps interactive Slack T2 approval clicks to this account.</span>
        </label>
        <label className="field">
          <span>Microsoft Teams user ID (optional)</span>
          <input
            value={teamsUserId}
            onChange={(e) => setTeamsUserId(e.target.value)}
            placeholder="AAD object ID or UPN"
            disabled={state.busy}
          />
          <span className="hint">Maps interactive Teams Adaptive Card T2 clicks to this account.</span>
        </label>
      </div>
      {state.error && (
        <p className="error-note" role="alert">
          {state.error}
        </p>
      )}
      {state.done && <p className="hint">Saved.</p>}
      <div className="row">
        <button type="submit" className="button primary" disabled={state.busy}>
          {state.busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </form>
  );
}
