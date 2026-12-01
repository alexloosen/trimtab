import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

/**
 * Stands in for the server under the supervisor: appends what it saw to the file in
 * FIXTURE_LOG, asks for a restart the first time, after changing its env file as an admin
 * editing .env would, then exits with FIXTURE_EXIT_CODE.
 */
const log = process.env.FIXTURE_LOG ?? '';
const starts = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0;
appendFileSync(log, `${JSON.stringify({ supervised: process.env.TRIMTAB_SUPERVISED ?? null, fromFile: process.env.FIXTURE_FROM_FILE ?? null })}\n`);
if (starts === 0) writeFileSync(process.env.FIXTURE_ENV_FILE ?? '', 'FIXTURE_FROM_FILE=second\n');
process.exit(starts === 0 ? 75 : Number(process.env.FIXTURE_EXIT_CODE ?? 0));
