#!/usr/bin/env node
import { createPool, migrate, verifyAudit } from '@trimtab/db';
import { loadConfig } from './config.ts';

const USAGE = `Usage: trimtab <command>

Commands:
  db migrate      Apply pending database migrations
  audit verify    Check the audit log's hash chain (exit code 1 if broken)`;

async function run(args: string[]): Promise<number> {
  const command = args.join(' ');
  if (command !== 'db migrate' && command !== 'audit verify') {
    console.log(USAGE);
    return command === '' || command === 'help' || command === '--help' ? 0 : 2;
  }

  const pool = createPool(loadConfig().databaseUrl);
  try {
    if (command === 'db migrate') {
      const applied = await migrate(pool);
      console.log(applied.length === 0 ? 'Database is up to date.' : `Applied: ${applied.join(', ')}`);
      return 0;
    }

    const result = await verifyAudit(pool);
    if (result.ok) {
      console.log(`Audit log intact: ${result.checked} entries, last hash ${result.cursor.prevHash}`);
      return 0;
    }
    console.error(`Audit log BROKEN at entry ${result.seq}: ${result.reason} (${result.checked} entries intact before it)`);
    return 1;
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
