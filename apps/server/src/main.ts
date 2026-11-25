import { readFile } from 'node:fs/promises';
import { DEFAULT_TENANT_ID, SERVER } from '@trimtab/core';
import { Installation } from '@trimtab/db';
import { buildApp, type TenantOptions } from './app.ts';
import { anchorFileFor, describePolicyFile, loadConfig } from './config.ts';
import { FileAnchorSink, PolicyService, StoredPolicy } from './services/index.ts';
import { loadTenantConfig, tenantsDirOf } from './tenant-config.ts';
import { setUpTenant, type TenantSetup } from './tenant-setup.ts';

const config = loadConfig();
const installation = new Installation(config.databaseUrl);
const tenantList = await installation.tenants().catch((error: unknown) => {
  throw new Error(`The database has no tenant list yet; run npm run db:migrate first (${error instanceof Error ? error.message : String(error)})`);
});

/** What the log says about each tenant once the server is up. */
const report: { tenantId: string; level: 'info' | 'warn'; line: string }[] = [];

/**
 * Activates a tenant's policy file if it has no policy yet (ADR 0018), and notes how the file
 * compares with the active policy.
 */
async function seedPolicy(tenantId: string, policyFile: string): Promise<void> {
  const status = await new PolicyService(installation.pool(tenantId)).fromFile(await readFile(policyFile, 'utf8'), policyFile, SERVER);
  report.push({ tenantId, level: status.kind === 'differs' ? 'warn' : 'info', line: describePolicyFile(status, policyFile) });
}

// The default tenant works with the environment; every other tenant with its file in the tenants
// directory, or simulated without one (ADR 0023).
const setups = new Map<string, TenantSetup>();
await seedPolicy(DEFAULT_TENANT_ID, config.policyFile);
setups.set(DEFAULT_TENANT_ID, await setUpTenant(config));
for (const tenant of tenantList) {
  if (tenant.id === DEFAULT_TENANT_ID) continue;
  const tenantConfig = await loadTenantConfig(tenant.id, process.env);
  if (!tenantConfig) {
    report.push({ tenantId: tenant.id, level: 'info', line: `No ${tenantsDirOf(process.env)}/${tenant.id}.yaml: every action is simulated, no agents start, no mail is read` });
    continue;
  }
  await seedPolicy(tenant.id, tenantConfig.policyFile);
  setups.set(tenant.id, await setUpTenant(tenantConfig));
}

const anchorsOf = (tenantId: string) => new FileAnchorSink(anchorFileFor(config.anchorFile, tenantId));
/** A tenant without a setup still anchors its audit log, to its own file. */
const optionsOf = (tenantId: string): TenantOptions => ({ ...setups.get(tenantId), anchors: anchorsOf(tenantId) });

const pool = installation.pool(DEFAULT_TENANT_ID);
const app = buildApp({
  ...optionsOf(DEFAULT_TENANT_ID),
  pool,
  policy: new StoredPolicy(pool),
  installation,
  tenantOptions: optionsOf,
  publicUrl: config.publicUrl,
  secureCookies: config.secureCookies,
  sessionHours: config.sessionHours,
  consoleDir: config.consoleDir,
  anchorIntervalMs: config.anchorMinutes * 60_000,
  runBackgroundJobs: true,
  logger: true,
});

async function shutdown(): Promise<void> {
  await app.close();
  for (const setup of setups.values()) setup.close();
  await installation.end();
}

process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());

if (!['127.0.0.1', 'localhost', '::1'].includes(config.host) && !config.secureCookies) {
  app.log.warn('Listening beyond localhost without TRIMTAB_SECURE_COOKIES=true: session cookies would travel unencrypted. Put the server behind HTTPS.');
}
app.log.info(`Tenants: ${tenantList.map((tenant) => tenant.id).join(', ')}; audit anchors every ${config.anchorMinutes} min, the default tenant's to ${config.anchorFile}`);
for (const [tenantId, setup] of setups) for (const line of setup.summary) report.push({ tenantId, level: 'info', line });
for (const { tenantId, level, line } of report) app.log[level](`[${tenantId}] ${line}`);
await app.listen({ host: config.host, port: config.port });
