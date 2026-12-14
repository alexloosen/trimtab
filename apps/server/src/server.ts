import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { DEFAULT_TENANT_ID, SERVER } from '@trimtab/core';
import { Installation } from '@trimtab/db';
import { buildApp, type TenantOptions } from './app.ts';
import { anchorFileFor, describePolicyFile, loadInstallationConfig } from './config.ts';
import { consoleBuildWarning } from './console-build.ts';
import { FileAnchorSink, PolicyService, StoredPolicy, type Services } from './services/index.ts';
import { releaseFeeds } from './services/delivery-service.ts';
import { identityGateway } from './services/identity-gateway.ts';
import { checkProjectConfiguration, projectAccess } from './services/project-access.ts';
import { SecretBox } from './settings/secret-box.ts';
import { RESTART_EXIT_CODE, SUPERVISED_VARIABLE } from './supervisor.ts';
import { assembleTenant, readStoredConfiguration, settingsOptionsFor } from './tenant-assembly.ts';
import { tenantsDirOf } from './tenant-config.ts';

// Load only installation-wide settings before connecting to Postgres so tenant settings stored in
// the database (e.g. a mail sender or GitHub repos set in the console) never block startup.
const config = loadInstallationConfig();
const gateway = identityGateway(process.env);
const feeds = releaseFeeds(process.env.TRIMTAB_RELEASE_FEEDS);
const projects = projectAccess(process.env.TRIMTAB_PROJECT_ACCESS);
const installation = new Installation(config.databaseUrl);
// Acquire before migrations, tenant construction and any attempt to recover abandoned runs.
await installation.acquireOwnership(() => {
  console.error('Lost the installation lock. Stopping workers immediately.');
  process.exit(1);
});

/** What the log says about each tenant once the server is up. */
const report: { tenantId: string; level: 'info' | 'warn'; line: string }[] = [];

// The database is brought up to date on every start (ADR 0033): migrations only add, and each runs
// under a lock, so updating is getting the new code and restarting.
const migrated = await installation.migrate().catch((error: unknown) => {
  throw new Error(`Can't reach or prepare the database in DATABASE_URL: ${error instanceof Error ? error.message : String(error)}`);
});
for (const [schema, names] of Object.entries(migrated)) {
  report.push({ tenantId: DEFAULT_TENANT_ID, level: 'info', line: `Database: applied ${names.join(', ')} to ${schema}` });
}
const tenantList = await installation.tenants();
for (const id of projects.keys()) await installation.tenant(id);
for (const id of feeds.keys()) await installation.tenant(id);
for (const { id } of tenantList) await checkProjectConfiguration(installation.pool(id), projects.get(id));
const consoleWarning = await consoleBuildWarning(config.consoleDir);
if (consoleWarning) report.push({ tenantId: DEFAULT_TENANT_ID, level: 'warn', line: consoleWarning });

/** Admins of the default tenant may restart the server from the console only if a supervisor started it (main.ts, ADR 0033). */
const restart =
  process.env[SUPERVISED_VARIABLE] === '1'
    ? // A moment later, so the admin's request is answered before the server closes.
      () => void setTimeout(() => void shutdown(RESTART_EXIT_CODE), 500)
    : null;

/**
 * Activates a tenant's policy file if it has no policy yet (ADR 0018), and notes how the file
 * compares with the active policy.
 */
async function seedPolicy(tenantId: string, policyFile: string, logToReport: boolean): Promise<void> {
  const status = await new PolicyService(installation.pool(tenantId)).fromFile(await readFile(policyFile, 'utf8'), policyFile, SERVER);
  if (logToReport) {
    report.push({ tenantId, level: status.kind === 'differs' ? 'warn' : 'info', line: describePolicyFile(status, policyFile) });
  }
}

// The default tenant works with the environment; every other tenant with its file in the tenants
// directory, or simulated without one (ADR 0023); what was set in the console goes over either (ADR 0031).
const { box, created: keyCreated } = await SecretBox.load(
  process.env.TRIMTAB_SECRET_KEY, config.secretKeyFile, config.requireSettingsKey ? 'require' : 'create',
);
if (keyCreated) {
  report.push({
    tenantId: DEFAULT_TENANT_ID,
    level: 'warn',
    line: `Created ${config.secretKeyFile}, the key for secrets set in the console. Back it up apart from the database: without it, those secrets can't be read.`,
  });
}

const anchorsOf = (tenantId: string) => new FileAnchorSink(anchorFileFor(config.anchorFile, tenantId));

/**
 * Loads fresh TenantOptions from Postgres + files for a tenant. Used at startup, on per-tenant
 * live reload after console settings change, and on first access to newly added tenants.
 */
async function loadTenantOptions(tenantId: string, initialBoot = false): Promise<TenantOptions> {
  const stored = await readStoredConfiguration(installation.pool(tenantId), tenantId, box);
  const assembled = await assembleTenant(tenantId, process.env, stored);
  const settings = { ...(await settingsOptionsFor(tenantId, process.env, box, assembled)), restart };
  if (!assembled) {
    if (initialBoot) {
      report.push({
        tenantId,
        level: 'info',
        line: `No ${tenantsDirOf(process.env)}/${tenantId}.yaml and nothing set in the console: every action is simulated, no agents start, no mail is read`,
      });
    }
    return { config: null, settings, anchors: anchorsOf(tenantId) };
  }
  await seedPolicy(tenantId, assembled.config.policyFile, initialBoot);
  if (initialBoot) {
    for (const line of assembled.setup.summary) report.push({ tenantId, level: 'info', line });
  }
  return {
    ...assembled.setup,
    config: assembled.config,
    settings,
    anchors: anchorsOf(tenantId),
  };
}

// Pre-assemble every existing tenant on boot so startup logs are complete and broken configs fail fast.
const initial = new Map<string, TenantOptions>();
for (const tenant of tenantList) {
  initial.set(tenant.id, await loadTenantOptions(tenant.id, true));
}

/**
 * A fresh installation (ADR 0030): the first admin is created in the console with a one-time code,
 * written to a file only whoever runs the server can read; the code itself never goes into the log.
 */
async function issueSetupCode(services: Services): Promise<void> {
  if (gateway && await services.firstAdmin.needed()) throw new Error('Provision a mapped administrator before enabling the identity gateway');
  if (!(await services.firstAdmin.needed())) {
    await rm(config.setupCodeFile, { force: true }).catch(() => undefined);
    return;
  }
  const code = services.firstAdmin.issueCode(() => void rm(config.setupCodeFile, { force: true }));
  await mkdir(dirname(config.setupCodeFile), { recursive: true });
  await writeFile(config.setupCodeFile, `${code}\n`, { mode: 0o600 });
  // Runs while the server starts listening, after the startup report: `app` exists by then.
  app.log.warn(`Nobody can log in yet. Open ${config.publicUrl} and create the first admin with the setup code in ${config.setupCodeFile}`);
}

const pool = installation.pool(DEFAULT_TENANT_ID);
const app = buildApp({
  ...(initial.get(DEFAULT_TENANT_ID) ?? {}),
  pool,
  policy: new StoredPolicy(pool),
  installation,
  tenantOptions: (tenantId) => {
    const cached = initial.get(tenantId);
    if (cached) initial.delete(tenantId);
    return cached;
  },
  loadTenantOptions: (tenantId) => loadTenantOptions(tenantId, false),
  publicUrl: config.publicUrl,
  secureCookies: config.secureCookies,
  sessionHours: config.sessionHours,
  gateway,
  releaseFeeds: feeds,
  projectAccess: projects,
  consoleDir: config.consoleDir,
  anchorIntervalMs: config.anchorMinutes * 60_000,
  runBackgroundJobs: true,
  onReady: issueSetupCode,
  logger: true,
});

let stopping = false;

/**
 * Stops once, however many signals arrive (a terminal and the supervisor may both send one):
 * anchors the audit log, interrupts running agents and closes the database.
 */
async function shutdown(exitCode = 0): Promise<void> {
  if (stopping) return;
  stopping = true;
  app.log.info(exitCode === RESTART_EXIT_CODE ? 'Restarting, as an admin asked in the console' : 'Stopping');
  await app.close();
  await installation.end();
  process.exit(exitCode);
}

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

if (!['127.0.0.1', 'localhost', '::1'].includes(config.host) && !config.secureCookies) {
  app.log.warn('Listening beyond localhost without TRIMTAB_SECURE_COOKIES=true: session cookies would travel unencrypted. Put the server behind HTTPS.');
}
app.log.info(`Tenants: ${tenantList.map((tenant) => tenant.id).join(', ')}; audit anchors every ${config.anchorMinutes} min, the default tenant's to ${config.anchorFile}`);
for (const { tenantId, level, line } of report) app.log[level](`[${tenantId}] ${line}`);
await app.listen({ host: config.host, port: config.port });
