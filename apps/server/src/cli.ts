#!/usr/bin/env node
import { createPool, migrate, verifyAudit, type Pool } from '@trimtab/db';
import { loadConfig, loadPolicy } from './config.ts';
import { seedDemo } from './demo.ts';
import { createServices } from './services/index.ts';

const USAGE = `Usage: trimtab <command>

Commands:
  db migrate      Apply pending database migrations
  audit verify    Check the audit log's hash chain (exit code 1 if broken)
  policy check    Validate the policy file and print its version
  demo seed       Add demo cases from the reference pipeline (new ones on every run)`;

const COMMANDS: Record<string, (pool: Pool) => Promise<number>> = {
  'db migrate': async (pool) => {
    const applied = await migrate(pool);
    console.log(applied.length === 0 ? 'Database is up to date.' : `Applied: ${applied.join(', ')}`);
    return 0;
  },
  'audit verify': async (pool) => {
    const result = await verifyAudit(pool);
    if (result.ok) {
      console.log(`Audit log intact: ${result.checked} entries, last hash ${result.cursor.prevHash}`);
      return 0;
    }
    console.error(`Audit log BROKEN at entry ${result.seq}: ${result.reason} (${result.checked} entries intact before it)`);
    return 1;
  },
  'demo seed': async (pool) => {
    const policy = await loadPolicy(loadConfig().policyFile);
    const result = await seedDemo(createServices(pool, policy));
    console.log(`Added ${result.cases} cases with ${result.actions} actions under ${policy.version}; ${result.queued} wait for approval.`);
    return 0;
  },
};

async function run(args: string[]): Promise<number> {
  const command = args.join(' ');
  if (command === 'policy check') {
    const config = loadConfig();
    const policy = await loadPolicy(config.policyFile);
    console.log(`${config.policyFile} is valid: ${policy.version}, ${policy.rules.length} rules`);
    return 0;
  }
  const handler = COMMANDS[command];
  if (!handler) {
    console.log(USAGE);
    return command === '' || command === 'help' || command === '--help' ? 0 : 2;
  }
  const pool = createPool(loadConfig().databaseUrl);
  try {
    return await handler(pool);
  } finally {
    await pool.end();
  }
}

try {
  process.exitCode = await run(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
