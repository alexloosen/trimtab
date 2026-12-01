import { useState, type ReactNode } from 'react';
import { api, type ConnectionCheck, type ConnectorActionType, type ConnectorOverview, type DocumentView, type SettingsOverview, type SetupArea } from '../api.ts';
import { TierBadge } from '../components/badges.tsx';
import { SchemaFields } from '../components/SchemaFields.tsx';
import { AreaSettingsForm, DocumentEditor, DocumentSource, VariablesEditor } from '../components/SettingsEditors.tsx';
import { ErrorNote, PageHeader } from '../components/page.tsx';
import { Json, Time } from '../components/values.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { can, useSession } from '../lib/session.ts';

const HANDLING: Record<ConnectorActionType['policy']['decision'], string> = {
  allow: 'runs at once',
  queue: 'waits for approval',
  deny: 'refused',
};

/** Tests the connection on the server, without carrying anything out, and shows what it found. */
function CheckConnection({ connector }: { connector: ConnectorOverview }) {
  const [state, setState] = useState<{ busy: boolean; result: ConnectionCheck | null; error: string | null }>({ busy: false, result: null, error: null });

  async function check() {
    setState({ busy: true, result: null, error: null });
    try {
      setState({ busy: false, result: await api.checkConnector(connector.id), error: null });
    } catch (e) {
      setState({ busy: false, result: null, error: e instanceof Error ? e.message : String(e) });
    }
  }

  const { result } = state;
  return (
    <div className="row">
      <button type="button" className="button small" onClick={() => void check()} disabled={state.busy}>
        {state.busy ? 'Testing…' : 'Test connection'}
      </button>
      {result && (
        <span className={result.ok ? 'check-ok small' : 'error-text small'} role="status">
          {result.ok ? '✓ ' : '✗ '}
          {result.detail} · <Time iso={result.checkedAt} />
        </span>
      )}
      {state.error && (
        <span className="error-text small" role="alert">
          {state.error}
        </span>
      )}
    </div>
  );
}

function ActionTypeRow({ spec }: { spec: ConnectorActionType }) {
  return (
    <tr>
      <td>
        <code>{spec.type}</code>
        {spec.route && <p className="muted small">→ {spec.route}</p>}
      </td>
      <td className="wide">
        {spec.description}
        <details className="schema-details">
          <summary className="muted small">What an agent sends</summary>
          <h4>Target</h4>
          <SchemaFields schema={spec.target} />
          <h4>Payload</h4>
          <SchemaFields schema={spec.payload} />
          <details>
            <summary className="muted small">As JSON Schema</summary>
            <div className="action-data">
              <Json value={spec.target} />
              <Json value={spec.payload} />
            </div>
          </details>
        </details>
      </td>
      <td>
        <TierBadge tier={spec.policy.tier} />
        <p className="muted small" title={`${spec.policy.reason} (rule: ${spec.policy.rule})`}>
          {HANDLING[spec.policy.decision]}
        </p>
        {spec.grantedTo && <p className="muted small">{spec.grantedTo.length > 0 ? `for ${spec.grantedTo.join(', ')}` : 'no agent may propose it'}</p>}
      </td>
      <td className="small">
        {spec.readOnly ? <span className="muted">reads only</span> : spec.undo ? spec.undo.how : <span className="muted">can't be undone</span>}
      </td>
    </tr>
  );
}

function ConnectorCard({ connector, mayCheck }: { connector: ConnectorOverview; mayCheck: boolean }) {
  return (
    <section className="card connector-card" aria-labelledby={`connector-${connector.id}`}>
      <header className="row">
        <h3 id={`connector-${connector.id}`}>{connector.name}</h3>
        <span className={connector.real ? 'badge status status-executed' : 'badge'}>{connector.real ? 'real' : 'simulated'}</span>
        <span className="muted small">
          {connector.types.length} action {connector.types.length === 1 ? 'type' : 'types'}
        </span>
      </header>
      <dl className="facts">
        {connector.details.map((detail) => (
          <div key={detail.label}>
            <dt>{detail.label}</dt>
            <dd>{detail.value}</dd>
          </div>
        ))}
      </dl>
      {mayCheck && connector.checkable && <CheckConnection connector={connector} />}
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Action type</th>
              <th>What it does</th>
              <th>Policy</th>
              <th>Undo</th>
            </tr>
          </thead>
          <tbody>
            {connector.types.map((spec) => (
              <ActionTypeRow key={spec.type} spec={spec} />
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function AreasTable({ areas, settings }: { areas: SetupArea[]; settings: SettingsOverview | null }) {
  const { bump } = useRefresh();
  const [editing, setEditing] = useState<string | null>(null);
  const editable = (area: string) => settings?.settings.some((setting) => setting.area === area) ?? false;
  return (
    <>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Area</th>
              <th>State</th>
              <th>Now</th>
              <th>Set with</th>
              {settings && <th />}
            </tr>
          </thead>
          <tbody>
            {areas.map((area) => (
              <tr key={area.name}>
                <td className="nowrap">{area.name}</td>
                <td>
                  <span className={area.state === 'on' ? 'badge status status-executed' : 'badge'}>{area.state}</span>
                </td>
                <td className="wide">{area.detail}</td>
                <td className="small">
                  {area.settings.map((setting) => (
                    <code key={setting} className="setting-name">
                      {setting}
                    </code>
                  ))}
                </td>
                {settings && (
                  <td className="nowrap">
                    {editable(area.name) && editing !== area.name && (
                      <button type="button" className="button small" onClick={() => setEditing(area.name)}>
                        Change
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* Below the table, not in it: a form inside would scroll sideways with it on a phone. */}
      {settings && editing && (
        <div className="card inline-editor">
          <h3>{editing}</h3>
          <AreaSettingsForm area={editing} overview={settings} onSaved={bump} onDone={() => setEditing(null)} />
        </div>
      )}
    </>
  );
}

/** The documents an admin can set here instead of in files: n8n action types, the pipeline, roles. */
function DocumentsTable({ settings }: { settings: SettingsOverview }) {
  const { bump } = useRefresh();
  const [editing, setEditing] = useState<string | null>(null);
  const rows: { key: string; name: ReactNode; what: string; document: DocumentView }[] = [
    { key: 'doc:n8n', name: 'n8n workflows', what: 'The action types n8n carries out, as YAML (see tenants/example.n8n.yaml.example)', document: settings.n8n },
    { key: 'doc:pipeline', name: 'Pipeline', what: 'Which agent starts when, as YAML (see pipelines/customer-request.yaml)', document: settings.pipeline },
    ...settings.roles.map((role) => ({
      key: `doc:role:${role.id}`,
      name: (
        <>
          Role <code>{role.id}</code>
        </>
      ),
      what: 'Front matter (description, tools, allow, workspace, runtime, model) and the instructions',
      document: role,
    })),
  ];
  const open = rows.find((row) => row.key === editing);
  return (
    <>
      <div className="table-wrap">
        <table className="table">
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                <td className="nowrap">{row.name}</td>
                <td className="wide">
                  <DocumentSource document={row.document} />
                </td>
                <td className="nowrap">
                  {editing !== row.key && (
                    <button type="button" className="button small" onClick={() => setEditing(row.key)}>
                      Edit
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open && (
        <div className="card inline-editor">
          <h3>{open.name}</h3>
          <DocumentEditor key={open.key} settingKey={open.key} document={open.document} what={open.what} onSaved={bump} onDone={() => setEditing(null)} />
        </div>
      )}
    </>
  );
}

const NEW_ROLE = '---\ndescription: What this role does.\ntools: []\n---\nYour instructions for the agent.\n';

function NewRole() {
  const { bump } = useRefresh();
  const [id, setId] = useState('');
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button type="button" className="button small" onClick={() => setOpen(true)}>
        Add a role
      </button>
    );
  }
  return (
    <div className="settings-form">
      <label className="field">
        <span>Role id</span>
        <input value={id} onChange={(e) => setId(e.target.value.toLowerCase())} placeholder="triage" pattern="[a-z0-9][a-z0-9._\-]*" />
      </label>
      {id && (
        <DocumentEditor
          settingKey={`doc:role:${id}`}
          document={{ console: null, base: null }}
          initialText={NEW_ROLE}
          what="Front matter and instructions"
          onSaved={bump}
          onDone={() => {
            setOpen(false);
            setId('');
          }}
        />
      )}
    </div>
  );
}

const RESTART_WAIT_MS = 90_000;

/**
 * Changes wait for a restart; admins restart the server here (ADR 0033), also after an update or an
 * edit of its environment, and the page reloads once the new server answers, known by its start time.
 */
function RestartNotice({ settings }: { settings: SettingsOverview }) {
  const [state, setState] = useState<{ restarting: boolean; error: string | null }>({ restarting: false, error: null });

  async function restart() {
    const confirmed = window.confirm(
      'Restart Trimtab now? It is gone for a few seconds, for every tenant; running agents are stopped and recorded as interrupted.',
    );
    if (!confirmed) return;
    setState({ restarting: true, error: null });
    try {
      await api.restartServer();
      const deadline = Date.now() + RESTART_WAIT_MS;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const now = await api.settings().catch(() => null);
        if (now && now.startedAt !== settings.startedAt) {
          window.location.reload();
          return;
        }
      }
      setState({ restarting: false, error: "The server hasn't come back yet. Its log says why; reload this page once it is up." });
    } catch (e) {
      setState({ restarting: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  return (
    <div className={settings.pending ? 'notice row' : 'restart-row row'} role="status">
      {settings.pending ? (
        <span>
          Changes made here wait for the server to restart; until then it works as this page shows.
          {!settings.restartable && ' Restart it the way it was started: this server was not started with npm start or as a service.'}
        </span>
      ) : (
        <span className="muted small">
          Running since <Time iso={settings.startedAt} />. A restart applies an update or a changed <code>.env</code>.
        </span>
      )}
      {settings.restartable && (
        <button type="button" className="button primary small" onClick={() => void restart()} disabled={state.restarting}>
          {state.restarting ? 'Restarting…' : 'Restart now'}
        </button>
      )}
      {state.error && (
        <span className="error-note" role="alert">
          {state.error}
        </span>
      )}
    </div>
  );
}

/**
 * What this tenant is connected to and what is switched on: which system carries out each action
 * type, what the policy does with it, and the rest of the configuration (ADRs 0029, 0031). Admins
 * change the configuration here; it applies when the server starts next.
 */
export function SetupView() {
  const { user } = useSession();
  const isAdmin = can(user, 'admin');
  const { version, bump } = useRefresh();
  const setup = useResource(`setup:${version}`, api.setup);
  const settings = useResource(`settings:${version}:${isAdmin}`, () => (isAdmin ? api.settings() : Promise.resolve(null)));
  const real = setup.data?.connectors.filter((connector) => connector.real) ?? [];
  const simulated = setup.data?.connectors.filter((connector) => !connector.real) ?? [];

  return (
    <>
      <PageHeader title="Setup">
        <span className="muted">
          Where approved actions go, and what else this tenant works with.{' '}
          {isAdmin ? 'Change it here; changes apply when the server restarts.' : 'Admins change it.'}
        </span>
      </PageHeader>
      {setup.error && <ErrorNote error={setup.error} />}
      {settings.error && <ErrorNote error={settings.error} />}
      {settings.data && (settings.data.pending || settings.data.restartable) && <RestartNotice settings={settings.data} />}
      {setup.data && (
        <>
          <section className="section">
            <h2>Connectors</h2>
            <p className="muted small">
              Each action type is carried out by one connector. Types without a real connector are simulated: they land in the outbox and nothing leaves
              Trimtab.
            </p>
            {[...real, ...simulated].map((connector) => (
              <ConnectorCard key={connector.id} connector={connector} mayCheck={isAdmin} />
            ))}
          </section>
          <section className="section">
            <h2>Configuration</h2>
            <p className="muted small">
              What is set here goes over the server's environment (<code>.env</code>) for the default tenant, and over <code>tenants/&lt;tenant&gt;.yaml</code>{' '}
              for others. Saving checks that the server could start with it. Secrets are never shown again.
            </p>
            <AreasTable areas={setup.data.areas} settings={settings.data ?? null} />
          </section>
          {settings.data && (
            <>
              <section className="section">
                <h2>Workflows, pipeline and roles</h2>
                <p className="muted small">Set here instead of in files. A file stays as it is and is used again once its version here is removed.</p>
                <DocumentsTable settings={settings.data} />
                <NewRole />
              </section>
              <section className="section">
                <h2>Secrets that files refer to</h2>
                <p className="muted small">
                  The n8n workflows and tenant files name secrets as <code>{'${NAME}'}</code>. Set them here instead of in the server's environment.
                </p>
                <VariablesEditor overview={settings.data} onSaved={bump} />
              </section>
            </>
          )}
        </>
      )}
    </>
  );
}
