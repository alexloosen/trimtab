import { readFile } from 'node:fs/promises';
import { GithubApi, GitWorkspace } from '@trimtab/connectors';
import { DEFAULT_TENANT_ID, SERVER } from '@trimtab/core';
import { Installation } from '@trimtab/db';
import { buildApp } from './app.ts';
import { anchorFileFor, describePolicyFile, loadConfig, loadPipeline } from './config.ts';
import { connectorsFrom } from './connectors.ts';
import { SmtpMailer } from './mail/mailer.ts';
import { ClaudeCodeLauncher } from './runner/claude-code-launcher.ts';
import { loadRoles } from './runner/roles.ts';
import { FileAnchorSink, PolicyService, StoredPolicy } from './services/index.ts';

const config = loadConfig();
const installation = new Installation(config.databaseUrl);
const tenantList = await installation.tenants().catch((error: unknown) => {
  throw new Error(`The database has no tenant list yet; run npm run db:migrate first (${error instanceof Error ? error.message : String(error)})`);
});
const pool = installation.pool(DEFAULT_TENANT_ID);
// The file only seeds the first version; after that the database says which policy applies (ADR 0018).
const policyFile = await new PolicyService(pool).fromFile(await readFile(config.policyFile, 'utf8'), config.policyFile, SERVER);
const connectors = connectorsFrom(config);
const roles = await loadRoles(config.rolesDir);
const pipeline = config.pipelineFile ? await loadPipeline(config.pipelineFile, roles.keys()) : null;
const mailer = config.smtp && config.mailFrom ? new SmtpMailer(config.smtp, config.mailFrom) : null;
const app = buildApp({
  pool,
  policy: new StoredPolicy(pool),
  installation,
  anchorsFor: (tenantId) => new FileAnchorSink(anchorFileFor(config.anchorFile, tenantId)),
  catalog: connectors.catalog,
  mailer,
  publicUrl: config.publicUrl,
  secureCookies: config.secureCookies,
  sessionHours: config.sessionHours,
  consoleDir: config.consoleDir,
  anchors: new FileAnchorSink(config.anchorFile),
  anchorIntervalMs: config.anchorMinutes * 60_000,
  runner: {
    launcher: config.runner ? new ClaudeCodeLauncher({ command: config.runner.command, commandArgs: config.runner.commandArgs, maxBudgetUsd: config.runner.maxBudgetUsd }) : null,
    roles,
    workspace: config.github ? new GitWorkspace(config.github) : null,
    repos: config.github?.repos ?? [],
    runsDir: config.runsDir,
    mcpUrl: config.runnerMcpUrl,
    timeoutMinutes: config.runner?.timeoutMinutes ?? 30,
    concurrency: config.runner?.concurrency ?? 1,
  },
  pipeline,
  mail: config.imap ? { imap: config.imap, pollMs: config.mailPollSeconds * 1000 } : undefined,
  github: config.github
    ? { api: new GithubApi({ token: config.github.token, baseUrl: config.github.apiUrl }), pollMs: config.github.pollSeconds * 1000 }
    : undefined,
  runBackgroundJobs: true,
  logger: true,
});

async function shutdown(): Promise<void> {
  await app.close();
  connectors.close();
  mailer?.close();
  await installation.end();
}

process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());

if (!['127.0.0.1', 'localhost', '::1'].includes(config.host) && !config.secureCookies) {
  app.log.warn('Listening beyond localhost without TRIMTAB_SECURE_COOKIES=true: session cookies would travel unencrypted. Put the server behind HTTPS.');
}
if (policyFile.kind === 'differs') app.log.warn(describePolicyFile(policyFile, config.policyFile));
else app.log.info(describePolicyFile(policyFile, config.policyFile));
app.log.info(`Audit anchors every ${config.anchorMinutes} min to ${config.anchorFile}`);
app.log.info(`Tenants: ${tenantList.map((tenant) => tenant.id).join(", ")}; tenants other than default simulate every action until they are configured`);
app.log.info(connectors.real.length > 0 ? `Carried out for real: ${connectors.real.join(', ')}; everything else is simulated` : 'All connectors are simulated (outbox)');
app.log.info(mailer ? `Approvers with an email address are notified from ${config.mailFrom?.address}` : 'Notifications are off (no SMTP)');
app.log.info(
  config.github
    ? `GitHub: ${config.github.repos.join(', ')}, working copies in ${config.github.workspaceDir}, pull requests checked every ${config.github.pollSeconds} s`
    : 'GitHub is simulated (TRIMTAB_GITHUB_TOKEN not set)',
);
app.log.info(
  config.runner
    ? `Agent runs: ${config.runner.command}, ${config.runner.concurrency} at a time, at most ${config.runner.timeoutMinutes} min${config.runner.maxBudgetUsd === null ? '' : ` and ${config.runner.maxBudgetUsd} USD`} each`
    : 'Agent runs are off (TRIMTAB_RUNNER not set)',
);
app.log.info(
  pipeline && config.runner
    ? `Pipeline: ${pipeline.version}, ${pipeline.rules.length} rules`
    : `The pipeline is off (${pipeline ? 'needs TRIMTAB_RUNNER' : 'TRIMTAB_PIPELINE=off'})`,
);
app.log.info(config.imap ? `Inbound mail: ${config.imap.user}@${config.imap.host}, every ${config.mailPollSeconds} s` : 'Inbound mail is off (TRIMTAB_IMAP_HOST not set)');
await app.listen({ host: config.host, port: config.port });
