import type { Role, User } from '@trimtab/core';
import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { Empty, ErrorNote, PageHeader } from '../components/page.tsx';
import { ContactForm } from '../components/ContactForm.tsx';
import { SecretNotice } from '../components/SecretNotice.tsx';
import { Time } from '../components/values.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { useSession } from '../lib/session.ts';

const ROLES: { value: Role; label: string }[] = [
  { value: 'auditor', label: 'Auditor: reads everything' },
  { value: 'approver', label: 'Approver: also decides actions' },
  { value: 'admin', label: 'Admin: also manages people and agents' },
];

interface Secret {
  title: string;
  value: string;
}

function AddUserForm({ onCreated }: { onCreated: (secret: Secret) => void }) {
  const [id, setId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState<Role>('approver');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { user, password } = await api.createUser(id.trim(), displayName.trim(), role);
      setId('');
      setDisplayName('');
      onCreated({ title: `Initial password for ${user.id}`, value: password });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card form-card" onSubmit={submit}>
      <div className="form-grid">
        <label className="field">
          <span>User id</span>
          <input value={id} onChange={(e) => setId(e.target.value)} placeholder="jane" pattern="[a-z0-9][a-z0-9._\-]*" required disabled={busy} />
        </label>
        <label className="field">
          <span>Name</span>
          <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Jane Doe" required disabled={busy} />
        </label>
        <label className="field">
          <span>Role</span>
          <select value={role} onChange={(e) => setRole(e.target.value as Role)} disabled={busy}>
            {ROLES.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && (
        <p className="error-note" role="alert">
          {error}
        </p>
      )}
      <div className="row">
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? 'Creating…' : 'Create user'}
        </button>
        <span className="muted small">A random password is generated and shown once.</span>
      </div>
    </form>
  );
}

interface UserRowProps {
  user: User;
  isSelf: boolean;
  onSecret: (s: Secret) => void;
  onEditContact: () => void;
  onError: (e: string) => void;
}

function UserRow({ user, isSelf, onSecret, onEditContact, onError }: UserRowProps) {
  const { bump } = useRefresh();
  const [busy, setBusy] = useState(false);

  async function run(task: () => Promise<unknown>) {
    setBusy(true);
    try {
      await task();
      bump();
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <tr>
      <td>
        <code>{user.id}</code>
        {isSelf && <span className="muted small"> (you)</span>}
      </td>
      <td className="wide">{user.displayName}</td>
      <td>
        <select
          aria-label={`Role of ${user.id}`}
          value={user.role}
          disabled={busy}
          onChange={(e) => run(() => api.updateUser(user.id, { role: e.target.value as Role }))}
        >
          {ROLES.map((r) => (
            <option key={r.value} value={r.value}>
              {r.value}
            </option>
          ))}
        </select>
      </td>
      <td>
        <span className={`badge status ${user.status === 'active' ? 'agent-active' : 'agent-paused'}`}>{user.status}</span>
      </td>
      <td className="nowrap">
        {user.email ?? <span className="muted">none</span>}
        {user.notifyByEmail && <span className="muted small"> · notified</span>}
      </td>
      <td className="muted nowrap">{user.lastLoginAt ? <Time iso={user.lastLoginAt} /> : 'never'}</td>
      <td className="nowrap">
        <div className="row">
          <button
            type="button"
            className="button small"
            disabled={busy || isSelf}
            title={isSelf ? 'You cannot disable yourself' : undefined}
            onClick={() => run(() => api.updateUser(user.id, { status: user.status === 'active' ? 'disabled' : 'active' }))}
          >
            {user.status === 'active' ? 'Disable' : 'Enable'}
          </button>
          <button type="button" className="button small" disabled={busy} onClick={onEditContact}>
            Email
          </button>
          <button
            type="button"
            className="button small"
            disabled={busy}
            onClick={() =>
              window.confirm(`Set a new password for ${user.id}? Their sessions end.`) &&
              run(async () => {
                const { password } = await api.resetPassword(user.id);
                onSecret({ title: `New password for ${user.id}`, value: password });
              })
            }
          >
            Reset password
          </button>
        </div>
      </td>
    </tr>
  );
}

/** People and their roles. Admins only; the server refuses everyone else. */
export function UsersView() {
  const { user: me } = useSession();
  const { version, bump } = useRefresh();
  const users = useResource(`users:${version}`, api.users);
  const [secret, setSecret] = useState<Secret | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Edited above the table rather than in it: a form in a row would scroll sideways with the table on a phone.
  const [editingContact, setEditingContact] = useState<User | null>(null);

  return (
    <>
      <PageHeader title="Users">
        <span className="muted">Who may read, decide and manage. Every change is recorded in the audit log.</span>
      </PageHeader>
      {secret && <SecretNotice title={secret.title} secret={secret.value} onDone={() => setSecret(null)} />}
      {users.error && <ErrorNote error={users.error} />}
      {error && (
        <p className="error-note" role="alert">
          {error}
        </p>
      )}
      {editingContact && (
        <section className="section">
          <div className="row">
            <h2>Email of {editingContact.id}</h2>
            <button type="button" className="button small" onClick={() => setEditingContact(null)}>
              Close
            </button>
          </div>
          <ContactForm
            key={editingContact.id}
            user={editingContact}
            onSave={(contact) => api.setContact(editingContact.id, contact)}
            onSaved={() => {
              setEditingContact(null);
              bump();
            }}
          />
        </section>
      )}
      {users.data?.length === 0 && <Empty title="No users." />}
      {users.data && users.data.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>User</th>
                <th>Name</th>
                <th>Role</th>
                <th>Status</th>
                <th>Email</th>
                <th>Last login</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {users.data.map((user) => (
                <UserRow
                  key={user.id}
                  user={user}
                  isSelf={user.id === me.id}
                  onSecret={setSecret}
                  onEditContact={() => setEditingContact(user)}
                  onError={(message) => setError(message)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
      <section className="section">
        <h2>Add a user</h2>
        <AddUserForm
          onCreated={(created) => {
            setSecret(created);
            bump();
          }}
        />
      </section>
    </>
  );
}
