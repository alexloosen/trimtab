import { createPool } from '@trimtab/db';
import { buildApp } from './app.ts';
import { loadConfig, loadPolicy } from './config.ts';
import { FileAnchorSink } from './services/index.ts';

const config = loadConfig();
const policy = await loadPolicy(config.policyFile);
const pool = createPool(config.databaseUrl);
const app = buildApp({
  pool,
  policy,
  secureCookies: config.secureCookies,
  sessionHours: config.sessionHours,
  consoleDir: config.consoleDir,
  anchors: new FileAnchorSink(config.anchorFile),
  anchorIntervalMs: config.anchorMinutes * 60_000,
  runBackgroundJobs: true,
  logger: true,
});

async function shutdown(): Promise<void> {
  await app.close();
  await pool.end();
}

process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());

if (!['127.0.0.1', 'localhost', '::1'].includes(config.host) && !config.secureCookies) {
  app.log.warn('Listening beyond localhost without TRIMTAB_SECURE_COOKIES=true: session cookies would travel unencrypted. Put the server behind HTTPS.');
}
app.log.info(`Policy ${policy.version}; audit anchors every ${config.anchorMinutes} min to ${config.anchorFile}`);
await app.listen({ host: config.host, port: config.port });
