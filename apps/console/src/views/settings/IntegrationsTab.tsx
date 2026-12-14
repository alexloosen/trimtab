import type {
  ConnectionTestResult,
  GithubConfigView,
  MailConfigView,
  N8nActionTypeConfig,
  N8nConfigView,
  SchemaObject,
  TenantConfigOverview,
} from '@trimtab/core';
import { useState, type FormEvent, type ReactNode } from 'react';
import { redactSensitiveText, WORKFLOW_ACTION } from '@trimtab/core/domain';
import { api } from '../../api.ts';
import { Drawer } from '../../components/ui/Drawer.tsx';
import { CheckIcon, GithubIcon, MailIcon, PlusIcon, TrashIcon, WorkflowIcon, XIcon } from '../../components/ui/Icons.tsx';
import { Disclosure, StatusPill, Switch, Tabs } from '../../components/ui/Primitives.tsx';
import { useToast } from '../../components/ui/Toast.tsx';

// Show the recipient without echoing user info, webhook paths or signed query strings.
function destination(value: string) {
  if (!value.trim()) return 'no server selected';
  if (URL.canParse(value)) {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') return redactSensitiveText(url.origin);
  }
  return 'check the server address';
}

function mailHost(value: string) {
  if (!value.trim()) return 'no host selected';
  return /^[\w.-]+$/.test(value.trim()) ? redactSensitiveText(value.trim()) : 'check the host name';
}

function SharingPreview({ children }: { children: ReactNode }) {
  return (
    <section className="callout stack-sm" aria-label="Data sharing preview" style={{ overflowWrap: 'anywhere' }}>
      <strong>Before you connect</strong>
      {children}
    </section>
  );
}

function fieldNames(schema: SchemaObject) {
  const keys = Object.keys(schema.properties ?? {});
  return keys.length ? keys.map(key => redactSensitiveText(key)).join(', ') : 'all supplied fields';
}

function TestResultBadge({ result }: { result: ConnectionTestResult | null }) {
  if (!result) return null;
  return (
    <span className={result.ok ? 'test-result ok' : 'test-result fail'} role="status">
      {result.ok ? <CheckIcon size={14} /> : <XIcon size={14} />}
      <span>{result.detail}</span>
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/*                               Email Drawer                                 */
/* -------------------------------------------------------------------------- */

function EmailDrawer({
  open,
  mail,
  secretsEnabled,
  onSaved,
  onClose,
}: {
  open: boolean;
  mail: MailConfigView;
  secretsEnabled: boolean;
  onSaved: (next: TenantConfigOverview) => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const [tab, setTab] = useState<'smtp' | 'imap'>('smtp');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // SMTP fields
  const [smtpEnabled, setSmtpEnabled] = useState(mail.smtp.enabled || (!mail.smtp.configured && false));
  const [smtpHost, setSmtpHost] = useState(mail.smtp.host);
  const [smtpPort, setSmtpPort] = useState(mail.smtp.port ? String(mail.smtp.port) : '');
  const [smtpSecure, setSmtpSecure] = useState(mail.smtp.secure === null ? 'auto' : mail.smtp.secure ? 'true' : 'false');
  const [smtpUser, setSmtpUser] = useState(mail.smtp.user);
  const [smtpPassword, setSmtpPassword] = useState('');
  const [clearSmtpPassword, setClearSmtpPassword] = useState(false);
  const [mailFrom, setMailFrom] = useState(mail.smtp.from);
  const [simulateAgents, setSimulateAgents] = useState(mail.smtp.simulateAgents);
  const [smtpTest, setSmtpTest] = useState<ConnectionTestResult | null>(null);
  const [testingSmtp, setTestingSmtp] = useState(false);

  // IMAP fields
  const [imapEnabled, setImapEnabled] = useState(mail.imap.enabled);
  const [imapHost, setImapHost] = useState(mail.imap.host);
  const [imapPort, setImapPort] = useState(mail.imap.port ? String(mail.imap.port) : '');
  const [imapSecure, setImapSecure] = useState(mail.imap.secure === null ? 'true' : mail.imap.secure ? 'true' : 'false');
  const [imapUser, setImapUser] = useState(mail.imap.user);
  const [imapPassword, setImapPassword] = useState('');
  const [clearImapPassword, setClearImapPassword] = useState(false);
  const [imapMailbox, setImapMailbox] = useState(mail.imap.mailbox);
  const [draftsMailbox, setDraftsMailbox] = useState(mail.imap.draftsMailbox);
  const [pollSeconds, setPollSeconds] = useState(mail.imap.pollSeconds ? String(mail.imap.pollSeconds) : '60');
  const [opensCases, setOpensCases] = useState(mail.imap.opensCases);
  const [imapTest, setImapTest] = useState<ConnectionTestResult | null>(null);
  const [testingImap, setTestingImap] = useState(false);

  async function runSmtpTest() {
    setTestingSmtp(true);
    setSmtpTest(null);
    try {
      const res = await api.testMailConfig({
        target: 'smtp',
        host: smtpHost.trim() || undefined,
        port: smtpPort.trim() ? Number(smtpPort) : null,
        secure: smtpSecure === 'auto' ? null : smtpSecure === 'true',
        user: smtpUser.trim(),
        password: clearSmtpPassword ? null : smtpPassword || undefined,
      });
      setSmtpTest(res);
    } catch (e) {
      setSmtpTest({ ok: false, detail: e instanceof Error ? e.message : String(e), checkedAt: new Date().toISOString() });
    } finally {
      setTestingSmtp(false);
    }
  }

  async function runImapTest() {
    setTestingImap(true);
    setImapTest(null);
    try {
      const res = await api.testMailConfig({
        target: 'imap',
        host: imapHost.trim() || undefined,
        port: imapPort.trim() ? Number(imapPort) : null,
        secure: imapSecure === 'true',
        user: imapUser.trim(),
        password: clearImapPassword ? null : imapPassword || undefined,
        mailbox: imapMailbox.trim() || 'INBOX',
      });
      setImapTest(res);
    } catch (e) {
      setImapTest({ ok: false, detail: e instanceof Error ? e.message : String(e), checkedAt: new Date().toISOString() });
    } finally {
      setTestingImap(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const next = await api.updateMailConfig({
        smtp: {
          enabled: smtpEnabled,
          host: smtpHost,
          port: smtpPort.trim() ? Number(smtpPort) : null,
          secure: smtpSecure === 'auto' ? null : smtpSecure === 'true',
          user: smtpUser,
          ...(clearSmtpPassword ? { password: null } : smtpPassword ? { password: smtpPassword } : {}),
          from: mailFrom,
          simulateAgents,
        },
        imap: {
          enabled: imapEnabled,
          host: imapHost,
          port: imapPort.trim() ? Number(imapPort) : null,
          secure: imapSecure === 'true',
          user: imapUser,
          ...(clearImapPassword ? { password: null } : imapPassword ? { password: imapPassword } : {}),
          mailbox: imapMailbox,
          draftsMailbox,
          pollSeconds: pollSeconds.trim() ? Number(pollSeconds) : null,
          opensCases,
        },
      });
      onSaved(next);
      toast.success('Email configuration saved and applied live.');
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Drawer
      open={open}
      title="Email integration"
      subtitle="Configure outgoing SMTP mail and incoming IMAP mailbox in one place."
      onClose={busy ? () => undefined : onClose}
      footer={
        <>
          <button type="button" className="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="email-config-form" className="button primary" disabled={busy}>
            {busy ? 'Validating & applying…' : 'Save & apply'}
          </button>
        </>
      }
    >
      <Tabs
        tabs={[
          { id: 'smtp', label: 'Outgoing (SMTP)' },
          { id: 'imap', label: 'Incoming (IMAP)' },
        ]}
        active={tab}
        onChange={setTab}
      />
      <form id="email-config-form" className="stack" onSubmit={save}>
        <SharingPreview>
          <p>Connection tests can use saved credentials to sign in and check the mailbox. They send no email.</p>
          <p><strong>SMTP · {mailHost(smtpHost || mail.smtp.host)}</strong> receives addresses and approval notices with case
            and proposal details. {simulateAgents ? 'Agent mail stays simulated.' : 'Approved mail includes headers, subject and body.'}</p>
          <p><strong>IMAP · {mailHost(imapHost || mail.imap.host)}</strong> receives mailbox requests and approved drafts.
            Trimtab reads approval replies{opensCases ? ' and imports incoming mail into cases' : ''}.</p>
        </SharingPreview>
        {tab === 'smtp' ? (
          <>
            <Switch
              checked={smtpEnabled}
              onChange={setSmtpEnabled}
              label="Enable outgoing email"
              description="Sends approval notifications to humans and carries out approved agent mail."
              disabled={busy}
            />
            <div className="form-grid-2">
              <label className="field">
                <span>SMTP server host</span>
                <input value={smtpHost} onChange={(e) => setSmtpHost(e.target.value)} placeholder="smtp.example.com" disabled={busy} />
              </label>
              <label className="field">
                <span>Port</span>
                <input inputMode="numeric" value={smtpPort} onChange={(e) => setSmtpPort(e.target.value)} placeholder="587 (or 465 for TLS)" disabled={busy} />
              </label>
            </div>
            <label className="field">
              <span>Sender address</span>
              <input value={mailFrom} onChange={(e) => setMailFrom(e.target.value)} placeholder="Support <support@example.com>" disabled={busy} />
              <span className="field-help">Required whenever outgoing mail is enabled.</span>
            </label>
            <div className="form-grid-2">
              <label className="field">
                <span>Username (optional)</span>
                <input value={smtpUser} onChange={(e) => setSmtpUser(e.target.value)} placeholder="support@example.com" disabled={busy} />
              </label>
              <label className="field">
                <span>Password</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={smtpPassword}
                  onChange={(e) => {
                    setSmtpPassword(e.target.value);
                    setClearSmtpPassword(false);
                  }}
                  placeholder={mail.smtp.hasPassword && !clearSmtpPassword ? '•••••••• (saved)' : 'Enter password'}
                  disabled={busy || !secretsEnabled}
                />
                {mail.smtp.hasPassword && !clearSmtpPassword && (
                  <button type="button" className="link-button small" onClick={() => setClearSmtpPassword(true)}>
                    Remove saved password
                  </button>
                )}
              </label>
            </div>
            <Switch
              checked={simulateAgents}
              onChange={setSimulateAgents}
              label="Keep agent mail simulated (dry-run)"
              description="Approver notification emails still go out; agent mail.send actions stay in the outbox."
              disabled={busy}
            />
            <Disclosure title="Advanced SMTP settings">
              <label className="field">
                <span>TLS mode</span>
                <select value={smtpSecure} onChange={(e) => setSmtpSecure(e.target.value)} disabled={busy}>
                  <option value="auto">Automatic (TLS on port 465, STARTTLS otherwise)</option>
                  <option value="true">Implicit TLS from the start (port 465)</option>
                  <option value="false">STARTTLS / Plain (port 587)</option>
                </select>
              </label>
            </Disclosure>
            <div className="row">
              <button type="button" className="button small" onClick={() => void runSmtpTest()} disabled={testingSmtp || busy}>
                {testingSmtp ? 'Testing SMTP…' : 'Test SMTP connection'}
              </button>
              <TestResultBadge result={smtpTest} />
            </div>
          </>
        ) : (
          <>
            <Switch
              checked={imapEnabled}
              onChange={setImapEnabled}
              label="Enable incoming mailbox"
              description="Reads customer replies, approval replies, and saves drafts."
              disabled={busy}
            />
            <div className="form-grid-2">
              <label className="field">
                <span>IMAP server host</span>
                <input value={imapHost} onChange={(e) => setImapHost(e.target.value)} placeholder="imap.example.com" disabled={busy} />
              </label>
              <label className="field">
                <span>Port</span>
                <input inputMode="numeric" value={imapPort} onChange={(e) => setImapPort(e.target.value)} placeholder="993" disabled={busy} />
              </label>
            </div>
            <div className="form-grid-2">
              <label className="field">
                <span>Username</span>
                <input value={imapUser} onChange={(e) => setImapUser(e.target.value)} placeholder="support@example.com" disabled={busy} />
              </label>
              <label className="field">
                <span>Password</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={imapPassword}
                  onChange={(e) => {
                    setImapPassword(e.target.value);
                    setClearImapPassword(false);
                  }}
                  placeholder={mail.imap.hasPassword && !clearImapPassword ? '•••••••• (saved)' : 'Enter password'}
                  disabled={busy || !secretsEnabled}
                />
                {mail.imap.hasPassword && !clearImapPassword && (
                  <button type="button" className="link-button small" onClick={() => setClearImapPassword(true)}>
                    Remove saved password
                  </button>
                )}
              </label>
            </div>
            <Switch
              checked={opensCases}
              onChange={setOpensCases}
              label="New emails open cases"
              description="Turn off if this mailbox should only process APPROVE / REJECT replies to notifications."
              disabled={busy}
            />
            <Disclosure title="Advanced IMAP settings">
              <div className="stack">
                <div className="form-grid-2">
                  <label className="field">
                    <span>Mailbox folder</span>
                    <input value={imapMailbox} onChange={(e) => setImapMailbox(e.target.value)} placeholder="INBOX" disabled={busy} />
                  </label>
                  <label className="field">
                    <span>Drafts folder</span>
                    <input value={draftsMailbox} onChange={(e) => setDraftsMailbox(e.target.value)} placeholder="Drafts" disabled={busy} />
                  </label>
                </div>
                <div className="form-grid-2">
                  <label className="field">
                    <span>Check interval (seconds)</span>
                    <input inputMode="numeric" value={pollSeconds} onChange={(e) => setPollSeconds(e.target.value)} placeholder="60" disabled={busy} />
                  </label>
                  <label className="field">
                    <span>TLS encryption</span>
                    <select value={imapSecure} onChange={(e) => setImapSecure(e.target.value)} disabled={busy}>
                      <option value="true">TLS enabled (recommended)</option>
                      <option value="false">Plain / unencrypted (local test servers)</option>
                    </select>
                  </label>
                </div>
              </div>
            </Disclosure>
            <div className="row">
              <button type="button" className="button small" onClick={() => void runImapTest()} disabled={testingImap || busy}>
                {testingImap ? 'Testing IMAP…' : 'Test IMAP connection'}
              </button>
              <TestResultBadge result={imapTest} />
            </div>
          </>
        )}
        {error && (
          <p className="error-note" role="alert">
            {error}
          </p>
        )}
      </form>
    </Drawer>
  );
}

/* -------------------------------------------------------------------------- */
/*                               GitHub Drawer                                */
/* -------------------------------------------------------------------------- */

function GithubDrawer({
  open,
  github,
  secretsEnabled,
  onSaved,
  onClose,
}: {
  open: boolean;
  github: GithubConfigView;
  secretsEnabled: boolean;
  onSaved: (next: TenantConfigOverview) => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const [enabled, setEnabled] = useState(github.enabled);
  const [token, setToken] = useState('');
  const [clearToken, setClearToken] = useState(false);
  const [reposText, setReposText] = useState(github.repos.join('\n'));
  const [syncIssues, setSyncIssues] = useState(github.syncIssues);
  const [issueLabelsText, setIssueLabelsText] = useState(github.issueLabels.join(', '));
  const [pollSeconds, setPollSeconds] = useState(github.pollSeconds ? String(github.pollSeconds) : '60');
  const [apiUrl, setApiUrl] = useState(github.apiUrl === 'https://api.github.com' ? '' : github.apiUrl);
  const [gitUrl, setGitUrl] = useState(github.gitUrl === 'https://github.com' ? '' : github.gitUrl);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);

  const parsedRepos = () =>
    reposText
      .split(/[\n,]/)
      .map((line) => line.trim())
      .filter(Boolean);

  const parsedLabels = () =>
    issueLabelsText
      .split(/[\n,]/)
      .map((label) => label.trim())
      .filter(Boolean);

  async function runTest() {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testGithubConfig({
        token: clearToken ? null : token || undefined,
        repos: parsedRepos(),
        apiUrl: apiUrl.trim() || undefined,
      });
      setTestResult(res);
    } catch (e) {
      setTestResult({ ok: false, detail: e instanceof Error ? e.message : String(e), checkedAt: new Date().toISOString() });
    } finally {
      setTesting(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const next = await api.updateGithubConfig({
        enabled,
        ...(clearToken ? { token: null } : token ? { token } : {}),
        repos: parsedRepos(),
        pollSeconds: pollSeconds.trim() ? Number(pollSeconds) : null,
        apiUrl: apiUrl.trim(),
        gitUrl: gitUrl.trim(),
        syncIssues,
        issueLabels: parsedLabels(),
      });
      onSaved(next);
      toast.success('GitHub configuration saved and applied live.');
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Drawer
      open={open}
      title="GitHub integration"
      subtitle="Push agent branches, open pull requests, and track reviews & merges."
      onClose={busy ? () => undefined : onClose}
      footer={
        <>
          <button type="button" className="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="github-config-form" className="button primary" disabled={busy}>
            {busy ? 'Validating & applying…' : 'Save & apply'}
          </button>
        </>
      }
    >
      <form id="github-config-form" className="stack" onSubmit={save}>
        <SharingPreview>
          <p>Testing sends the new or saved token and repository names to <strong>{destination(apiUrl.trim() || github.apiUrl || 'https://api.github.com')}</strong> to check push access.</p>
          <p>When enabled, <strong>{destination(apiUrl.trim() || 'https://api.github.com')}</strong> receives pull request text,
            reviews and issue updates for {parsedRepos().length} selected {parsedRepos().length === 1 ? 'repository' : 'repositories'}.
            {syncIssues && ' Trimtab imports matching issues and comments.'}</p>
          <p>Git transfers credentials, branches and committed code to <strong>{destination(gitUrl.trim() || 'https://github.com')}</strong>.</p>
        </SharingPreview>
        <Switch
          checked={enabled}
          onChange={setEnabled}
          label="Enable GitHub connector"
          description="When off, git.push and pull request actions stay simulated in the outbox."
          disabled={busy}
        />
        <label className="field">
          <span>Fine-grained access token</span>
          <input
            type="password"
            autoComplete="new-password"
            value={token}
            onChange={(e) => {
              setToken(e.target.value);
              setClearToken(false);
            }}
            placeholder={github.hasToken && !clearToken ? '•••••••• (saved)' : 'github_pat_…'}
            disabled={busy || !secretsEnabled}
          />
          <span className="field-help">Needs Contents and Pull requests read/write access on the repositories below.</span>
          {github.hasToken && !clearToken && (
            <button type="button" className="link-button small" onClick={() => setClearToken(true)}>
              Remove saved token
            </button>
          )}
        </label>
        <label className="field">
          <span>Allowed repositories</span>
          <textarea
            rows={4}
            className="code"
            value={reposText}
            onChange={(e) => setReposText(e.target.value)}
            placeholder={'acme/web-app\nacme/backend'}
            disabled={busy}
          />
          <span className="field-help">One repository per line (`owner/name`). Trimtab refuses pushes to any other repository.</span>
        </label>

        <Switch
          checked={syncIssues}
          onChange={setSyncIssues}
          label="Sync GitHub issues into cases"
          description="Open issues in the repositories above automatically open Trimtab cases and sync comments into the conversation."
          disabled={busy}
        />

        {syncIssues && (
          <label className="field">
            <span>Issue label filter (optional)</span>
            <input
              value={issueLabelsText}
              onChange={(e) => setIssueLabelsText(e.target.value)}
              placeholder="trimtab, bug (leave empty for all open issues)"
              disabled={busy}
            />
            <span className="field-help">Comma-separated labels. Only issues carrying all listed labels are synced.</span>
          </label>
        )}

        <Disclosure title="Advanced & GitHub Enterprise">
          <div className="stack">
            <label className="field">
              <span>Pull request check interval (seconds)</span>
              <input inputMode="numeric" value={pollSeconds} onChange={(e) => setPollSeconds(e.target.value)} placeholder="60" disabled={busy} />
            </label>
            <label className="field">
              <span>API URL (GitHub Enterprise only)</span>
              <input value={apiUrl} onChange={(e) => setApiUrl(e.target.value)} placeholder="https://api.github.com" disabled={busy} />
            </label>
            <label className="field">
              <span>Git URL (GitHub Enterprise only)</span>
              <input value={gitUrl} onChange={(e) => setGitUrl(e.target.value)} placeholder="https://github.com" disabled={busy} />
            </label>
            <p className="muted small">
              Working copies directory (host setting): <code>{github.workspaceDir}</code>
            </p>
          </div>
        </Disclosure>

        <div className="row">
          <button type="button" className="button small" onClick={() => void runTest()} disabled={testing || busy}>
            {testing ? 'Testing GitHub…' : 'Test push access'}
          </button>
          <TestResultBadge result={testResult} />
        </div>

        {error && (
          <p className="error-note" role="alert">
            {error}
          </p>
        )}
      </form>
    </Drawer>
  );
}

/* -------------------------------------------------------------------------- */
/*                                n8n Drawer                                  */
/* -------------------------------------------------------------------------- */

interface FieldDraft {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'array';
  required: boolean;
  description: string;
}

function schemaToFields(schema: SchemaObject): FieldDraft[] {
  const props = typeof schema.properties === 'object' && schema.properties !== null ? (schema.properties as Record<string, SchemaObject>) : {};
  const req = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
  return Object.entries(props).map(([name, def]) => ({
    name,
    type: def.type === 'number' || def.type === 'boolean' || def.type === 'array' ? def.type : 'string',
    required: req.has(name),
    description: typeof def.description === 'string' ? def.description : '',
  }));
}

function fieldsToSchema(fields: FieldDraft[]): SchemaObject {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const field of fields) {
    const name = field.name.trim();
    if (!name) continue;
    properties[name] = {
      type: field.type,
      ...(field.type === 'array' ? { items: { type: 'string' } } : {}),
      ...(field.description.trim() ? { description: field.description.trim() } : {}),
    };
    if (field.required) required.push(name);
  }
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
}

function FieldBuilder({
  label,
  fields,
  onChange,
}: {
  label: string;
  fields: FieldDraft[];
  onChange: (next: FieldDraft[]) => void;
}) {
  return (
    <div className="stack-sm">
      <div className="row-between">
        <h4>{label}</h4>
        <button
          type="button"
          className="link-button small"
          onClick={() => onChange([...fields, { name: '', type: 'string', required: true, description: '' }])}
        >
          + Add field
        </button>
      </div>
      {fields.length === 0 && <p className="muted small">No fields defined yet.</p>}
      {fields.map((field, index) => (
        <div key={index} className="row" style={{ alignItems: 'center' }}>
          <input
            aria-label={`${label} field name`}
            style={{ flex: '1 1 110px' }}
            value={field.name}
            placeholder="ticketId"
            onChange={(e) => onChange(fields.map((f, i) => (i === index ? { ...f, name: e.target.value } : f)))}
          />
          <select
            aria-label={`${label} field type`}
            style={{ width: 105 }}
            value={field.type}
            onChange={(e) => onChange(fields.map((f, i) => (i === index ? { ...f, type: e.target.value as FieldDraft['type'] } : f)))}
          >
            <option value="string">text</option>
            <option value="number">number</option>
            <option value="boolean">boolean</option>
            <option value="array">list of text</option>
          </select>
          <label className="check small" style={{ whiteSpace: 'nowrap' }}>
            <input
              type="checkbox"
              checked={field.required}
              onChange={(e) => onChange(fields.map((f, i) => (i === index ? { ...f, required: e.target.checked } : f)))}
            />
            <span>Required</span>
          </label>
          <button
            type="button"
            className="icon-btn"
            aria-label="Remove field"
            onClick={() => onChange(fields.filter((_, i) => i !== index))}
          >
            <TrashIcon size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

function ActionTypeEditor({
  initial,
  onSave,
  onCancel,
}: {
  initial?: N8nActionTypeConfig;
  onSave: (spec: N8nActionTypeConfig) => void;
  onCancel: () => void;
}) {
  const [type, setType] = useState(initial?.type ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [webhook, setWebhook] = useState(initial?.webhook ?? '/webhook/');
  const [undo, setUndo] = useState(initial?.undo ?? '');
  const [undoHow, setUndoHow] = useState(initial?.undoHow ?? '');
  const [undoRestores, setUndoRestores] = useState(initial?.undoRestores ?? true);
  const [readOnly, setReadOnly] = useState(initial?.readOnly ?? false);
  const [targetFields, setTargetFields] = useState<FieldDraft[]>(() =>
    initial ? schemaToFields(initial.target) : [{ name: 'id', type: 'string', required: true, description: '' }],
  );
  const [payloadFields, setPayloadFields] = useState<FieldDraft[]>(() => (initial ? schemaToFields(initial.payload) : []));

  function submit() {
    if (!type.trim() || !description.trim() || !webhook.trim()) return;
    onSave({
      type: type.trim(),
      description: description.trim(),
      webhook: webhook.trim(),
      target: fieldsToSchema(targetFields),
      payload: fieldsToSchema(payloadFields),
      ...(undo.trim() ? { undo: undo.trim(), ...(undoHow.trim() ? { undoHow: undoHow.trim() } : {}), undoRestores } : {}),
      ...(readOnly ? { readOnly: true } : {}),
    });
  }

  return (
    <div className="card card-padded stack">
      <h3>{initial ? `Edit ${initial.type}` : 'New workflow action type'}</h3>
      <div className="form-grid-2">
        <label className="field">
          <span>Action type</span>
          <input value={type} onChange={(e) => setType(e.target.value)} placeholder="ticket.move" required />
        </label>
        <label className="field">
          <span>Webhook path</span>
          <input value={webhook} onChange={(e) => setWebhook(e.target.value)} placeholder="/webhook/ticket-move" required />
        </label>
      </div>
      <label className="field">
        <span>Description</span>
        <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Move a ticket to another list." required />
      </label>
      <FieldBuilder label="Target fields" fields={targetFields} onChange={setTargetFields} />
      <FieldBuilder label="Payload fields" fields={payloadFields} onChange={setPayloadFields} />
      <Disclosure title="Undo & Read-only options" defaultOpen={Boolean(undo || readOnly)}>
        <div className="stack">
          <Switch checked={readOnly} onChange={setReadOnly} label="Read-only action" description="Changes nothing outside, so there is nothing to undo." />
          {!readOnly && (
            <>
              <label className="field">
                <span>Undo webhook path (optional)</span>
                <input value={undo} onChange={(e) => setUndo(e.target.value)} placeholder="/webhook/ticket-move-undo" />
              </label>
              {undo.trim() && (
                <>
                  <label className="field">
                    <span>What undoing does</span>
                    <input value={undoHow} onChange={(e) => setUndoHow(e.target.value)} placeholder="Moves the ticket back to its previous list" />
                  </label>
                  <Switch
                    checked={undoRestores}
                    onChange={setUndoRestores}
                    label="Restores original state"
                    description="Turn off for counter-actions that leave a visible trace (e.g. a correction comment)."
                  />
                </>
              )}
            </>
          )}
        </div>
      </Disclosure>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="button small" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="button primary small" onClick={submit} disabled={!type.trim() || !description.trim() || !webhook.trim()}>
          Apply action type
        </button>
      </div>
    </div>
  );
}

function N8nDrawer({
  open,
  n8n,
  secretsEnabled,
  onSaved,
  onClose,
}: {
  open: boolean;
  n8n: N8nConfigView;
  secretsEnabled: boolean;
  onSaved: (next: TenantConfigOverview) => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const [tab, setTab] = useState<'connection' | 'types' | 'yaml'>('connection');
  const [enabled, setEnabled] = useState(n8n.enabled);
  const [baseUrl, setBaseUrl] = useState(n8n.baseUrl);
  const [secret, setSecret] = useState('');
  const [clearSecret, setClearSecret] = useState(false);
  const [token, setToken] = useState('');
  const [clearToken, setClearToken] = useState(false);
  const [timeoutSeconds, setTimeoutSeconds] = useState(String(n8n.timeoutSeconds));
  const [types, setTypes] = useState<N8nActionTypeConfig[]>(n8n.types);
  const [editingIndex, setEditingIndex] = useState<number | 'new' | null>(null);
  const [rawYaml, setRawYaml] = useState(n8n.rawYaml ?? '');
  const [yamlDirty, setYamlDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);

  async function runTest() {
    setTesting(true);
    setTestResult(null);
    try {
      setTestResult(await api.testN8nConfig({ baseUrl: baseUrl.trim() || undefined }));
    } catch (e) {
      setTestResult({ ok: false, detail: e instanceof Error ? e.message : String(e), checkedAt: new Date().toISOString() });
    } finally {
      setTesting(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const next = await api.updateN8nConfig({
        enabled,
        ...(clearSecret ? { secret: null } : secret ? { secret } : {}),
        ...(clearToken ? { token: null } : token ? { token } : {}),
        ...(yamlDirty
          ? { rawYaml: rawYaml.trim() ? rawYaml : null }
          : {
              baseUrl: baseUrl.trim(),
              timeoutSeconds: timeoutSeconds.trim() ? Number(timeoutSeconds) : 30,
              types,
            }),
      });
      onSaved(next);
      toast.success('n8n configuration saved and applied live.');
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Drawer
      open={open}
      title="n8n Workflows"
      subtitle="Connect custom action types to signed n8n webhooks."
      onClose={busy ? () => undefined : onClose}
      footer={
        <>
          <button type="button" className="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="n8n-config-form" className="button primary" disabled={busy}>
            {busy ? 'Validating & applying…' : 'Save & apply'}
          </button>
        </>
      }
    >
      <Tabs
        tabs={[
          { id: 'connection', label: 'Connection' },
          { id: 'types', label: 'Action types', count: types.length },
          { id: 'yaml', label: 'YAML' },
        ]}
        active={tab}
        onChange={setTab}
      />
      <form id="n8n-config-form" className="stack" onSubmit={save}>
        <SharingPreview>
          <p>Testing checks <strong>{destination(baseUrl.trim() || n8n.baseUrl)}</strong> for availability without sending a case.</p>
          {yamlDirty && <p>Edited YAML controls the destination and fields. Review its server and schemas before saving.
            The connection test still uses the address on the Connection tab.</p>}
          <p>When enabled, <strong>{yamlDirty ? 'the server in the YAML' : destination(baseUrl)}</strong> receives the action ID,
            type, full target and payload, case ID and reference, approver identity and comment.</p>
          {!yamlDirty && types.length > 0 && <Disclosure title="Fields sent by action type">
            {types.map((spec, index) => <p key={index}><strong>{redactSensitiveText(spec.type)}</strong>
              {' · Target — '}{fieldNames(spec.target)}{' · Payload — '}{fieldNames(spec.payload)}</p>)}
          </Disclosure>}
          <p>Webhooks can include an authentication token. Undo sends the prior result and reason.
            Callbacks include the decision, status, result or error.</p>
        </SharingPreview>
        {tab === 'connection' && (
          <>
            <Switch
              checked={enabled}
              onChange={setEnabled}
              label="Enable n8n workflows"
              description="Carries out custom action types via your n8n instance and sends callback results."
              disabled={busy}
            />
            <label className="field">
              <span>n8n instance URL</span>
              <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="http://localhost:5678" disabled={busy} />
            </label>
            <div className="form-grid-2">
              <label className="field">
                <span>Shared webhook secret</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={secret}
                  onChange={(e) => {
                    setSecret(e.target.value);
                    setClearSecret(false);
                  }}
                  placeholder={n8n.hasSecret && !clearSecret ? '•••••••• (saved)' : 'Shared HMAC secret'}
                  disabled={busy || !secretsEnabled}
                />
                <span className="field-help">Signs every webhook call with `x-trimtab-signature`.</span>
                {n8n.hasSecret && !clearSecret && n8n.secretSource === 'console' && (
                  <button type="button" className="link-button small" onClick={() => setClearSecret(true)}>
                    Remove saved secret
                  </button>
                )}
              </label>
              <label className="field">
                <span>Header auth token (optional)</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={token}
                  onChange={(e) => {
                    setToken(e.target.value);
                    setClearToken(false);
                  }}
                  placeholder={n8n.hasToken && !clearToken ? '•••••••• (saved)' : 'Optional x-trimtab-token'}
                  disabled={busy || !secretsEnabled}
                />
                <span className="field-help">For n8n's built-in Header Auth webhook option.</span>
              </label>
            </div>
            <label className="field" style={{ maxWidth: 220 }}>
              <span>Webhook timeout (seconds)</span>
              <input inputMode="numeric" value={timeoutSeconds} onChange={(e) => setTimeoutSeconds(e.target.value)} placeholder="30" disabled={busy} />
            </label>
            <div className="row">
              <button type="button" className="button small" onClick={() => void runTest()} disabled={testing || busy}>
                {testing ? 'Checking n8n…' : 'Test n8n health'}
              </button>
              <TestResultBadge result={testResult} />
            </div>
          </>
        )}

        {tab === 'types' && (
          <div className="stack">
            <div className="row-between">
              <p className="muted small">Define each action type that n8n executes. Agents receive these schemas automatically over MCP and REST.</p>
              {editingIndex === null && !types.some(type => type.type === WORKFLOW_ACTION.type) && (
                <button type="button" className="button small" onClick={() => {
                  setYamlDirty(false);
                  setTypes(previous => [...previous, WORKFLOW_ACTION]);
                }}>Add guided test ledger</button>
              )}
              {editingIndex === null && (
                <button type="button" className="button small" onClick={() => setEditingIndex('new')}>
                  <PlusIcon size={14} /> Add action type
                </button>
              )}
            </div>

            {editingIndex !== null && (
              <ActionTypeEditor
                initial={editingIndex === 'new' ? undefined : types[editingIndex]}
                onCancel={() => setEditingIndex(null)}
                onSave={(spec) => {
                  setYamlDirty(false);
                  if (editingIndex === 'new') setTypes((prev) => [...prev, spec]);
                  else setTypes((prev) => prev.map((item, i) => (i === editingIndex ? spec : item)));
                  setEditingIndex(null);
                }}
              />
            )}

            {types.length === 0 && editingIndex === null && (
              <p className="hint">No workflow action types yet. Add at least one before enabling n8n.</p>
            )}

            {types.map((spec, index) => (
              <div key={`${spec.type}-${index}`} className="card card-padded stack-sm">
                <div className="row-between">
                  <div className="row">
                    <code>{spec.type}</code>
                    <span className="muted small">→ {spec.webhook}</span>
                    {spec.undo && <span className="badge">undoable</span>}
                    {spec.readOnly && <span className="badge">read-only</span>}
                  </div>
                  <div className="row">
                    <button type="button" className="button small" onClick={() => setEditingIndex(index)}>
                      Edit
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`Remove ${spec.type}`}
                      onClick={() => {
                        setYamlDirty(false);
                        setTypes((prev) => prev.filter((_, i) => i !== index));
                      }}
                    >
                      <TrashIcon size={14} />
                    </button>
                  </div>
                </div>
                <p className="muted small">{spec.description}</p>
              </div>
            ))}
          </div>
        )}

        {tab === 'yaml' && (
          <div className="stack">
            <p className="muted small">
              Advanced view: edit the complete n8n YAML definition directly. Secrets set in the Connection tab are injected automatically.
            </p>
            <label className="field">
              <span>n8n YAML</span>
              <textarea
                className="document-editor"
                rows={18}
                spellCheck={false}
                value={rawYaml}
                onChange={(e) => {
                  setRawYaml(e.target.value);
                  setYamlDirty(true);
                }}
                placeholder={'baseUrl: http://localhost:5678\ntypes:\n  - type: ticket.move\n    ...'}
                disabled={busy}
              />
            </label>
          </div>
        )}

        {error && (
          <p className="error-note" role="alert">
            {error}
          </p>
        )}
      </form>
    </Drawer>
  );
}

/* -------------------------------------------------------------------------- */
/*                            Integrations Hub Tab                            */
/* -------------------------------------------------------------------------- */

export function IntegrationsTab({
  config,
  onUpdated,
}: {
  config: TenantConfigOverview;
  onUpdated: (next: TenantConfigOverview) => void;
}) {
  const [drawer, setDrawer] = useState<'mail' | 'github' | 'n8n' | null>(null);
  const mailReal = config.mail.smtp.enabled || config.mail.imap.enabled;

  return (
    <div className="stack">
      <p className="muted">
        Test a connection before saving. Saving applies the configuration immediately. Required unavailable connectors hold work.
        Check each effect in the <a href="#/settings/actions">Action Catalog</a> and simulations in the <a href="#/outbox">Outbox</a>.
      </p>

      <div className="card-grid">
        <article className="card integration-card">
          <div className="integration-card-head">
            <div className="integration-title-wrap">
              <span className="integration-icon">
                <MailIcon size={18} />
              </span>
              <div>
                <h3>Email (SMTP & IMAP)</h3>
                <span className="muted small">Customer mail, drafts & approval replies</span>
              </div>
            </div>
            <StatusPill tone={mailReal ? 'connected' : 'simulated'} label={mailReal ? 'Configured' : 'Simulated'} />
          </div>
          <div className="integration-meta">
            <p>SMTP receives recipients, message content and approval notices. IMAP reads the selected mailbox and stores drafts when enabled.</p>
            <span>
              <strong>Outgoing:</strong>{' '}
              {config.mail.smtp.enabled
                ? `${config.mail.smtp.from || config.mail.smtp.host}${config.mail.smtp.simulateAgents ? ' (agent mail simulated)' : ''}`
                : 'Off (simulated)'}
            </span>
            <span>
              <strong>Incoming:</strong>{' '}
              {config.mail.imap.enabled
                ? `${config.mail.imap.user}@${config.mail.imap.host} · ${config.mail.imap.opensCases ? 'opens cases' : 'approval replies only'}`
                : 'Off'}
            </span>
          </div>
          <div className="integration-card-foot">
            <span className="muted small">Actions: mail.send, mail.draft</span>
            <button type="button" className="button small primary" onClick={() => setDrawer('mail')}>
              Configure
            </button>
          </div>
        </article>

        <article className="card integration-card">
          <div className="integration-card-head">
            <div className="integration-title-wrap">
              <span className="integration-icon">
                <GithubIcon size={18} />
              </span>
              <div>
                <h3>GitHub</h3>
                <span className="muted small">Branches, pull requests & review tracking</span>
              </div>
            </div>
            <StatusPill tone={config.github.enabled ? 'connected' : 'simulated'} label={config.github.enabled ? 'Configured' : 'Simulated'} />
          </div>
          <div className="integration-meta">
            <p>GitHub receives pushed code, branch names, PR descriptions, reviews and issue updates for these repositories.</p>
            <span>
              <strong>Repositories:</strong>{' '}
              {config.github.repos.length > 0 ? config.github.repos.join(', ') : <span className="muted">none configured</span>}
            </span>
            <span>
              <strong>Polling:</strong> {config.github.enabled ? `every ${config.github.pollSeconds ?? 60} s` : 'Off'}
              {config.github.enabled && config.github.syncIssues && (
                <> · syncing issues{config.github.issueLabels.length > 0 ? ` (${config.github.issueLabels.join(', ')})` : ''}</>
              )}
            </span>
          </div>
          <div className="integration-card-foot">
            <span className="muted small">Actions: git.push, pr.*, issue.*</span>
            <button type="button" className="button small primary" onClick={() => setDrawer('github')}>
              Configure
            </button>
          </div>
        </article>

        <article className="card integration-card">
          <div className="integration-card-head">
            <div className="integration-title-wrap">
              <span className="integration-icon">
                <WorkflowIcon size={18} />
              </span>
              <div>
                <h3>n8n Workflows</h3>
                <span className="muted small">Govern any external automation via webhooks</span>
              </div>
            </div>
            <StatusPill tone={config.n8n.enabled ? 'connected' : 'off'} label={config.n8n.enabled ? 'Configured' : 'Off'} />
          </div>
          <div className="integration-meta">
            <p>n8n receives the action ID, target, payload, case reference and approval details at the configured webhook.</p>
            <span>
              <strong>Instance:</strong> {config.n8n.baseUrl ? destination(config.n8n.baseUrl) : <span className="muted">not configured</span>}
            </span>
            <span>
              <strong>Action types:</strong>{' '}
              {config.n8n.types.length > 0 ? config.n8n.types.map((t) => t.type).join(', ') : <span className="muted">none</span>}
            </span>
          </div>
          <div className="integration-card-foot">
            <span className="muted small">Signed HMAC webhooks</span>
            <button type="button" className="button small primary" onClick={() => setDrawer('n8n')}>
              Configure
            </button>
          </div>
        </article>
      </div>

      {drawer === 'mail' && (
        <EmailDrawer
          key="mail-drawer"
          open
          mail={config.mail}
          secretsEnabled={config.system.secretsEnabled}
          onSaved={onUpdated}
          onClose={() => setDrawer(null)}
        />
      )}
      {drawer === 'github' && (
        <GithubDrawer
          key="github-drawer"
          open
          github={config.github}
          secretsEnabled={config.system.secretsEnabled}
          onSaved={onUpdated}
          onClose={() => setDrawer(null)}
        />
      )}
      {drawer === 'n8n' && (
        <N8nDrawer
          key="n8n-drawer"
          open
          n8n={config.n8n}
          secretsEnabled={config.system.secretsEnabled}
          onSaved={onUpdated}
          onClose={() => setDrawer(null)}
        />
      )}
    </div>
  );
}
