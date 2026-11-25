import { GithubApi, GitWorkspace, type ConnectorCatalog, type N8nConnector } from '@trimtab/connectors';
import type { Pipeline } from '@trimtab/pipeline';
import { loadPipeline, type Config } from './config.ts';
import { connectorsFrom } from './connectors.ts';
import type { ImapSettings } from './mail/imap-watcher.ts';
import { SmtpMailer, type Mailer } from './mail/mailer.ts';
import { loadN8nSettings } from './n8n-config.ts';
import { ClaudeCodeLauncher } from './runner/claude-code-launcher.ts';
import { loadRoles } from './runner/roles.ts';
import type { RunnerOptions } from './services/index.ts';

/** What a tenant works with besides its data (ADR 0023): connectors, mail, agents and pipeline. */
export interface TenantSetup {
  catalog: ConnectorCatalog;
  mailer: Mailer | null;
  runner: Omit<RunnerOptions, 'onError'>;
  pipeline: Pipeline | null;
  mail?: { imap: ImapSettings; pollMs: number; opensCases: boolean };
  github?: { api: GithubApi; pollMs: number };
  /** Sends callbacks to the workflows that wait for their actions (ADR 0024); null without n8n. */
  callbacks: N8nConnector | null;
  /** One line each on what is real and what is off, for the server's log. */
  summary: string[];
  /** Releases the connections the setup holds. */
  close(): void;
}

/** Builds a tenant's setup from its configuration: the default tenant's environment, or a tenant's file. */
export async function setUpTenant(config: Config, env: NodeJS.ProcessEnv = process.env): Promise<TenantSetup> {
  const n8n = config.n8nFile ? await loadN8nSettings(config.n8nFile, env) : null;
  const connectors = connectorsFrom(config, n8n);
  const roles = await loadRoles(config.rolesDir);
  const pipeline = config.pipelineFile ? await loadPipeline(config.pipelineFile, roles.keys()) : null;
  const mailer = config.smtp && config.mailFrom ? new SmtpMailer(config.smtp, config.mailFrom) : null;
  const runner = config.runner;
  return {
    catalog: connectors.catalog,
    mailer,
    runner: {
      launcher: runner ? new ClaudeCodeLauncher({ command: runner.command, commandArgs: runner.commandArgs, maxBudgetUsd: runner.maxBudgetUsd }) : null,
      roles,
      workspace: config.github ? new GitWorkspace(config.github) : null,
      repos: config.github?.repos ?? [],
      runsDir: config.runsDir,
      mcpUrl: config.runnerMcpUrl,
      timeoutMinutes: runner?.timeoutMinutes ?? 30,
      concurrency: runner?.concurrency ?? 1,
    },
    pipeline,
    mail: config.imap ? { imap: config.imap, pollMs: config.mailPollSeconds * 1000, opensCases: config.mailOpensCases } : undefined,
    github: config.github
      ? { api: new GithubApi({ token: config.github.token, baseUrl: config.github.apiUrl }), pollMs: config.github.pollSeconds * 1000 }
      : undefined,
    callbacks: connectors.n8n,
    summary: [
      connectors.real.length > 0 ? `Carried out for real: ${connectors.real.join(', ')}; everything else is simulated` : 'All connectors are simulated (outbox)',
      mailer ? `Approvers with an email address are notified from ${config.mailFrom?.address}` : 'Notifications are off (no SMTP)',
      config.github
        ? `GitHub: ${config.github.repos.join(', ')}, working copies in ${config.github.workspaceDir}, pull requests checked every ${config.github.pollSeconds} s`
        : 'GitHub is simulated (TRIMTAB_GITHUB_TOKEN not set)',
      runner
        ? `Agent runs: ${runner.command}, ${runner.concurrency} at a time, at most ${runner.timeoutMinutes} min${runner.maxBudgetUsd === null ? '' : ` and ${runner.maxBudgetUsd} USD`} each`
        : 'Agent runs are off (TRIMTAB_RUNNER not set)',
      pipeline && runner
        ? `Pipeline: ${pipeline.version}, ${pipeline.rules.length} rules`
        : `The pipeline is off (${pipeline ? 'needs TRIMTAB_RUNNER' : 'TRIMTAB_PIPELINE=off'})`,
      n8n ? `n8n: ${n8n.types.map((spec) => spec.type).join(', ')} through ${n8n.baseUrl}` : 'n8n is off (TRIMTAB_N8N_FILE not set)',
      config.imap ? `Inbound mail: ${config.imap.user}@${config.imap.host}, every ${config.mailPollSeconds} s${config.mailOpensCases ? '' : ', approval replies only'}` : 'Inbound mail is off (TRIMTAB_IMAP_HOST not set)',
    ],
    close: () => {
      connectors.close();
      mailer?.close();
    },
  };
}
