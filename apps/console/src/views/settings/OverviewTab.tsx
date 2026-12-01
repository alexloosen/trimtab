import type { ConnectorOverviewView, TenantConfigOverview } from '@trimtab/core';
import { CheckIcon, CpuIcon, GithubIcon, MailIcon, PipelineIcon, PlugIcon, WorkflowIcon } from '../../components/ui/Icons.tsx';
import { StatusPill } from '../../components/ui/Primitives.tsx';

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
  const simulatedCount = connectors.filter((c) => !c.real).reduce((sum, c) => sum + c.types.length, 0);
  const realActionCount = realConnectors.reduce((sum, c) => sum + c.types.length, 0);
  const readyRuntimes = config?.runtimes.providers.filter((p) => p.enabled && p.available) ?? [];
  const hasMail = Boolean(config?.mail.smtp.enabled || config?.mail.imap.enabled);
  const hasGithubOrN8n = Boolean(config?.github.enabled || config?.n8n.enabled);

  const checklist = config
    ? [
        {
          id: 'mail',
          done: hasMail,
          title: 'Connect email (notifications & replies)',
          detail: hasMail
            ? `${config.mail.smtp.enabled ? `SMTP ${config.mail.smtp.host}` : 'SMTP off'} · ${config.mail.imap.enabled ? `IMAP ${config.mail.imap.host}` : 'IMAP off'}`
            : 'Configure SMTP to notify approvers and send agent mail, plus IMAP for inbound replies.',
          href: '#/settings/integrations',
          action: hasMail ? 'Edit email' : 'Set up email',
        },
        {
          id: 'systems',
          done: hasGithubOrN8n,
          title: 'Connect GitHub or n8n workflows',
          detail: hasGithubOrN8n
            ? [
                config.github.enabled ? `GitHub (${config.github.repos.length} repo${config.github.repos.length === 1 ? '' : 's'})` : null,
                config.n8n.enabled ? `n8n (${config.n8n.types.length} action type${config.n8n.types.length === 1 ? '' : 's'})` : null,
              ]
                .filter(Boolean)
                .join(' · ')
            : 'Connect GitHub for pushes and pull requests, or n8n to govern existing automation workflows.',
          href: '#/settings/integrations',
          action: hasGithubOrN8n ? 'Manage' : 'Connect',
        },
        {
          id: 'runtimes',
          done: readyRuntimes.length > 0,
          title: 'Enable at least one AI runtime (optional)',
          detail:
            readyRuntimes.length > 0
              ? `Ready: ${readyRuntimes.map((p) => p.name).join(', ')}`
              : 'Enable Claude Code, Codex CLI, or Gemini CLI with an API key so Trimtab can start agent runs.',
          href: '#/settings/runtimes',
          action: readyRuntimes.length > 0 ? 'Manage runtimes' : 'Configure runtimes',
        },
        {
          id: 'pipeline',
          done: config.pipeline.active,
          title: 'Review automatic pipeline rules (optional)',
          detail: config.pipeline.active
            ? `${config.pipeline.rules.length} active rules in ${config.pipeline.id ?? 'pipeline'}`
            : config.pipeline.runnerRequired
              ? 'Pipeline is enabled but waiting for an available AI runtime.'
              : 'Map case events (new mail, approved specs, opened PRs) to automatic agent runs.',
          href: '#/settings/pipeline',
          action: 'Open pipeline',
        },
      ]
    : [];

  const completedSteps = checklist.filter((step) => step.done).length;

  return (
    <div className="stack">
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

      {isAdmin && config && (
        <section className="section" style={{ marginTop: 8 }}>
          <div className="section-head">
            <h2>Setup checklist</h2>
            <span className="muted small">
              {completedSteps} of {checklist.length} configured
            </span>
          </div>
          <div className="card checklist">
            {checklist.map((step) => (
              <div key={step.id} className="checklist-item">
                <div className="checklist-left">
                  <span className={step.done ? 'checklist-dot done' : 'checklist-dot'} aria-hidden="true">
                    {step.done && <CheckIcon size={13} />}
                  </span>
                  <div className="stack-sm" style={{ gap: 2 }}>
                    <strong>{step.title}</strong>
                    <span className="muted small">{step.detail}</span>
                  </div>
                </div>
                <a className="button small" href={step.href}>
                  {step.action}
                </a>
              </div>
            ))}
          </div>
        </section>
      )}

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
