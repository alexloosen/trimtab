import type { ConnectorOverviewView, TenantConfigOverview } from '@trimtab/core';
import { CpuIcon, GithubIcon, MailIcon, PipelineIcon, PlugIcon, WorkflowIcon } from '../../components/ui/Icons.tsx';
import { GettingStarted } from './GettingStarted.tsx';
import { StatusPill } from '../../components/ui/Primitives.tsx';
import { useSession } from '../../lib/session.ts';

function workstationLink(value?: string) {
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
      /^(127\.|localhost$|\[::1\]$|0\.0\.0\.0$|\[::\]$)/.test(url.hostname)) return null;
  return url.origin;
}

export function OverviewTab({
  config,
  connectors,
  isAdmin,
}: {
  config: TenantConfigOverview | null;
  connectors: ConnectorOverviewView[];
  isAdmin: boolean;
}) {
  const realConnectors = connectors.filter((c) => c.real && c.id !== 'policy');
  const { tenant, gateway } = useSession();
  const link = workstationLink(location.origin) ?? workstationLink(config?.system.publicUrl);
  const simulatedCount = connectors.filter((c) => !c.real).reduce((sum, c) => sum + c.types.length, 0);
  const realActionCount = realConnectors.reduce((sum, c) => sum + c.types.length, 0);
  const readyRuntimes = config?.runtimes.providers.filter((p) => p.enabled && p.available) ?? [];
  return (
    <div className="stack">
      {isAdmin && config && <GettingStarted config={config} />}
      <details className="card card-pad">
        <summary>Open Trimtab on another workstation</summary>
        {link ? (
          <p>Open <a href={link} style={{ overflowWrap: 'anywhere' }}>{link}</a> on the other computer.
            For a private LAN link, pair each Windows desktop once before opening it.</p>
        ) : gateway ? (
          <p>Ask your administrator for the company HTTPS sign-in address.</p>
        ) : (
          <>
            <p>This address works only on this computer. Keep one server running and connect from the other PC.</p>
            <ol>
              <li>On the Windows server, open <strong>Share Trimtab.cmd</strong> on a trusted private network.</li>
              <li>On the desktop, open <strong>Pair Trimtab.exe</strong> once and enter the line shown on the server.
                Windows administrator approval is required.</li>
              <li>Use the HTTPS link printed by the server. If your company already provides a link, use it directly.</li>
            </ol>
          </>
        )}
        <p>Select project <strong>{tenant.id}</strong>, sign in with your own account and bookmark Home.
          Keep Docker, the database and agent credentials on the server.</p>
      </details>
      <div className="stat-grid">
        <div className="card stat-card">
          <span className="stat-label">Live integrations</span>
          <span className="stat-value">{realConnectors.length}</span>
          <span className="muted small">
            {realActionCount} real · {simulatedCount} simulated actions
          </span>
        </div>
        <div className="card stat-card">
          <span className="stat-label">AI runtimes ready</span>
          <span className="stat-value">{config ? readyRuntimes.length : '—'}</span>
          <span className="muted small">
            {config ? (readyRuntimes.length > 0 ? readyRuntimes.map((r) => r.id).join(', ') : 'External MCP/REST agents only') : 'Admin view'}
          </span>
        </div>
        <div className="card stat-card">
          <span className="stat-label">Pipeline</span>
          <span className="stat-value">{config ? (config.pipeline.active ? 'Active' : config.pipeline.enabled ? 'Waiting' : 'Off') : '—'}</span>
          <span className="muted small">
            {config ? `${config.pipeline.rules.length} rule${config.pipeline.rules.length === 1 ? '' : 's'} configured` : 'Admin view'}
          </span>
        </div>
        <div className="card stat-card">
          <span className="stat-label">Configuration mode</span>
          <span className="stat-value">{config?.system.liveReload ? 'Live' : 'Restart'}</span>
          <span className="muted small">
            {config?.system.liveReload ? 'Changes apply immediately' : 'Changes apply after restart'}
          </span>
        </div>
      </div>

      <section className="section" style={{ marginTop: 8 }}>
        <div className="section-head">
          <h2>Connected systems</h2>
          <a className="small" href="#/settings/actions">
            Inspect full action catalog →
          </a>
        </div>
        <div className="card-grid">
          {config ? (
            <>
              <div className="card integration-card">
                <div className="integration-card-head">
                  <div className="integration-title-wrap">
                    <span className="integration-icon">
                      <MailIcon size={18} />
                    </span>
                    <div>
                      <h3>Email</h3>
                      <span className="muted small">SMTP & IMAP</span>
                    </div>
                  </div>
                  <StatusPill
                    tone={config.mail.smtp.enabled || config.mail.imap.enabled ? 'connected' : 'simulated'}
                    label={config.mail.smtp.enabled || config.mail.imap.enabled ? 'Connected' : 'Simulated'}
                  />
                </div>
                <p className="muted small">
                  {config.mail.smtp.enabled ? `Sending via ${config.mail.smtp.host}` : 'Outgoing mail simulated'} ·{' '}
                  {config.mail.imap.enabled ? `Reading ${config.mail.imap.mailbox}` : 'Inbound off'}
                </p>
                {isAdmin && (
                  <div className="integration-card-foot">
                    <span className="muted small">Source: {config.mail.smtp.source}</span>
                    <a className="button small" href="#/settings/integrations">
                      Configure
                    </a>
                  </div>
                )}
              </div>

              <div className="card integration-card">
                <div className="integration-card-head">
                  <div className="integration-title-wrap">
                    <span className="integration-icon">
                      <GithubIcon size={18} />
                    </span>
                    <div>
                      <h3>GitHub</h3>
                      <span className="muted small">Push & Pull Requests</span>
                    </div>
                  </div>
                  <StatusPill tone={config.github.enabled ? 'connected' : 'simulated'} label={config.github.enabled ? 'Connected' : 'Simulated'} />
                </div>
                <p className="muted small">
                  {config.github.enabled ? `${config.github.repos.length} repositories connected` : 'Git pushes and PRs stay simulated in the outbox.'}
                </p>
                {isAdmin && (
                  <div className="integration-card-foot">
                    <span className="muted small">Source: {config.github.source}</span>
                    <a className="button small" href="#/settings/integrations">
                      Configure
                    </a>
                  </div>
                )}
              </div>

              <div className="card integration-card">
                <div className="integration-card-head">
                  <div className="integration-title-wrap">
                    <span className="integration-icon">
                      <WorkflowIcon size={18} />
                    </span>
                    <div>
                      <h3>n8n Workflows</h3>
                      <span className="muted small">Custom webhooks</span>
                    </div>
                  </div>
                  <StatusPill tone={config.n8n.enabled ? 'connected' : 'off'} label={config.n8n.enabled ? 'Connected' : 'Off'} />
                </div>
                <p className="muted small">
                  {config.n8n.enabled
                    ? `${config.n8n.types.length} custom action type${config.n8n.types.length === 1 ? '' : 's'} via ${config.n8n.baseUrl}`
                    : 'Connect an existing n8n workflow to govern custom actions.'}
                </p>
                {isAdmin && (
                  <div className="integration-card-foot">
                    <span className="muted small">Source: {config.n8n.source}</span>
                    <a className="button small" href="#/settings/integrations">
                      Configure
                    </a>
                  </div>
                )}
              </div>
            </>
          ) : (
            connectors.map((connector) => (
              <div key={connector.id} className="card integration-card">
                <div className="integration-card-head">
                  <div className="integration-title-wrap">
                    <span className="integration-icon">
                      {connector.id === 'mail' ? (
                        <MailIcon size={18} />
                      ) : connector.id === 'github' ? (
                        <GithubIcon size={18} />
                      ) : connector.id === 'n8n' ? (
                        <WorkflowIcon size={18} />
                      ) : (
                        <PlugIcon size={18} />
                      )}
                    </span>
                    <div>
                      <h3>{connector.name}</h3>
                      <span className="muted small">
                        {connector.types.length} action {connector.types.length === 1 ? 'type' : 'types'}
                      </span>
                    </div>
                  </div>
                  <StatusPill tone={connector.real ? 'connected' : 'simulated'} label={connector.real ? 'Real' : 'Simulated'} />
                </div>
                <dl className="facts">
                  {connector.details.map((detail) => (
                    <div key={detail.label}>
                      <dt>{detail.label}</dt>
                      <dd>{detail.value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))
          )}
        </div>
      </section>

      {isAdmin && config && (
        <section className="section" style={{ marginTop: 8 }}>
          <h2>Quick links</h2>
          <div className="row">
            <a className="button small" href="#/settings/runtimes">
              <CpuIcon size={14} /> AI Runtimes
            </a>
            <a className="button small" href="#/settings/pipeline">
              <PipelineIcon size={14} /> Pipeline
            </a>
            <a className="button small" href="#/agents">
              Manage Agents & Roles
            </a>
            <a className="button small" href="#/policy">
              Governance Policy
            </a>
          </div>
        </section>
      )}
    </div>
  );
}
