import { createPool } from '@trimtab/db';
import { buildApp } from './app.ts';
import { loadConfig, loadPolicy } from './config.ts';

const config = loadConfig();
const policy = await loadPolicy(config.policyFile);
const pool = createPool(config.databaseUrl);
const app = buildApp({ pool, policy, operator: config.operator, consoleDir: config.consoleDir, logger: true });

async function shutdown(): Promise<void> {
  await app.close();
  await pool.end();
}

process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());

app.log.info(`Policy ${policy.version}, operator ${config.operator?.id ?? '(none: decisions are refused)'}`);
await app.listen({ host: config.host, port: config.port });
