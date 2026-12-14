import type { Role, User } from '@trimtab/core';
import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { ContactForm } from '../components/ContactForm.tsx';
import { AdminChatLinks } from '../components/ChatLinks.tsx';
import { Empty, ErrorNote, PageHeader } from '../components/page.tsx';
import { SecretNotice } from '../components/SecretNotice.tsx';
import { Drawer } from '../components/ui/Drawer.tsx';
import { PlusIcon } from '../components/ui/Icons.tsx';
import { ConfirmDialog, Modal } from '../components/ui/Modal.tsx';
import { useToast } from '../components/ui/Toast.tsx';
import { Time } from '../components/values.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { useSession } from '../lib/session.ts';

const ROLES: { value: Role; label: string }[] = [
  { value: 'auditor', label: 'Auditor — reads everything' },
  { value: 'approver', label: 'Approver — also decides actions' },
  { value: 'admin', label: 'Admin — also manages people, agents, and settings' },
];

interface Secret {
  title: string;
  value: string;
}

function AddUserModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (secret: Secret | null) => void }) {
  const { gateway } = useSession();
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
      setRole('approver');
      onCreated(password && !gateway ? { title: `Initial password for ${user.id}`, value: password } : null);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} title="Add user" onClose={busy ? () => undefined : onClose}
      subtitle={gateway ? 'The installation operator must map this user to a verified identity before sign-in.' : 'A random password is generated and shown once.'}>
      <form className="stack" onSubmit={submit}>
        <label className="field">
          <span>User id</span>
          <input value={id} onChange={(e) => setId(e.target.value)} placeholder="jane" pattern="[a-z0-9][a-z0-9._\-]*" required autoFocus disabled={busy} />
        </label>
        <label className="field">
          <span>Display name</span>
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
        {error && (
          <p className="error-note" role="alert">
            {error}
          </p>
        )}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={busy}>
            {busy ? 'Creating…' : 'Create user'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

interface UserRowProps {
  user: User;
  isSelf: boolean;
  onEditContact: () => void;
  onAskReset: () => void;
  onError: (e: string) => void;
}

function UserRow({ user, isSelf, onEditContact, onAskReset, onError }: UserRowProps) {
  const { bump } = useRefresh();
  const toast = useToast();
  const { tenant, gateway, user: me } = useSession();
  const [confirmDisable, setConfirmDisable] = useState(false);
  const [busy, setBusy] = useState(false);

  async function run(task: () => Promise<unknown>, successMessage: string) {
    setBusy(true);
    try {
      await task();
      bump();
      toast.success(successMessage);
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
          onChange={(e) => {
            const nextRole = e.target.value as Role;
            void run(() => api.updateUser(user.id, { role: nextRole }), `Changed ${user.id} to ${nextRole}.`);
          }}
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
        {user.notifyByEmail && !gateway && !me.projects && <span className="muted small"> · notified</span>}
        {user.slackUserId && <div className="small">Slack linked</div>}
        {user.teamsUserId && <div className="small">Teams linked</div>}
      </td>
      <td className="muted nowrap">{user.lastLoginAt ? <Time iso={user.lastLoginAt} /> : 'never'}</td>
      <td className="nowrap">
        <div className="row">
          <button
            type="button"
            className="button small"
            disabled={busy || isSelf}
            title={isSelf ? 'You cannot disable yourself' : undefined}
            onClick={() => user.status === 'active' ? setConfirmDisable(true)
              : void run(() => api.updateUser(user.id, { status: 'active' }), `Enabled ${user.id}.`)}
          >
            {user.status === 'active' ? 'Disable' : 'Enable'}
          </button>
          <ConfirmDialog
            open={confirmDisable}
            title={`Disable ${user.displayName}?`}
            message={`This ends all sessions for ${user.id} in ${tenant.name}, revokes chat links and prevents new sign-ins here. Other tenants keep their own accounts.`}
            confirmLabel="Disable account"
            danger
            busy={busy}
            onCancel={() => setConfirmDisable(false)}
            onConfirm={() => void run(() => api.updateUser(user.id, { status: 'disabled' }), `Disabled ${user.id}.`)
              .finally(() => setConfirmDisable(false))}
          />
          <button type="button" className="button small" disabled={busy} onClick={onEditContact}>
            Contact
          </button>
          {!gateway && <button type="button" className="button small" disabled={busy} onClick={onAskReset}>
            Reset password
          </button>}
        </div>
      </td>
    </tr>
  );
}

/** People and their roles. Admins only; the server refuses everyone else. */
export function UsersView() {
  const { user: me, tenant } = useSession();
  const toast = useToast();
  const { version, bump } = useRefresh();
  const users = useResource(`users:${version}`, api.users);
  const [secret, setSecret] = useState<Secret | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [editingContact, setEditingContact] = useState<User | null>(null);
  const [resetTarget, setResetTarget] = useState<User | null>(null);
  const [resetBusy, setResetBusy] = useState(false);

  async function confirmReset() {
    if (!resetTarget) return;
    setResetBusy(true);
    try {
      const { password } = await api.resetPassword(resetTarget.id);
      setSecret({ title: `New password for ${resetTarget.id}`, value: password });
      setResetTarget(null);
      bump();
      toast.success(`Password reset for ${resetTarget.id}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setResetTarget(null);
    } finally {
      setResetBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Users"
        subtitle={`Manage access in ${tenant.name}. Auditors can read, approvers also decide and admins manage settings and people.`}
        actions={
          <button type="button" className="button primary" onClick={() => setAddOpen(true)}>
            <PlusIcon size={15} />
            Add user
          </button>
        }
      />

      {secret && <SecretNotice title={secret.title} secret={secret.value} onDone={() => setSecret(null)} />}
      {users.error && <ErrorNote error={users.error} />}
      {error && (
        <p className="error-note" role="alert">
          {error}
        </p>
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
                <th>Contact</th>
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
                  onEditContact={() => setEditingContact(user)}
                  onAskReset={() => setResetTarget(user)}
                  onError={(message) => setError(message)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      <AddUserModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onCreated={(created) => {
          setSecret(created);
          bump();
          toast.success('User created.');
        }}
      />

      <Drawer
        open={editingContact !== null}
        title={editingContact ? `Contact settings for ${editingContact.displayName}` : 'Contact settings'}
        subtitle={editingContact ? `Account: ${editingContact.id}` : undefined}
        narrow
        onClose={() => setEditingContact(null)}
      >
        {editingContact && <AdminChatLinks user={editingContact} onChanged={() => {
          setEditingContact(null);
          bump();
          toast.success('Chat link removed.');
        }} />}
        {editingContact && (
          <ContactForm
            key={editingContact.id}
            user={editingContact}
            onSave={(contact) => api.setContact(editingContact.id, contact)}
            onSaved={() => {
              setEditingContact(null);
              bump();
              toast.success('Contact settings updated.');
            }}
          />
        )}
      </Drawer>

      <ConfirmDialog
        open={resetTarget !== null}
        title={resetTarget ? `Reset password for ${resetTarget.id}?` : 'Reset password'}
        message="A new random password will be generated and all active sessions for this user will end immediately."
        confirmLabel="Reset password"
        danger
        busy={resetBusy}
        onConfirm={() => void confirmReset()}
        onCancel={() => setResetTarget(null)}
      />
    </>
  );
}
