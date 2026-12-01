import { fileURLToPath } from 'node:url';
import { supervise } from './supervisor.ts';

/**
 * Starts Trimtab: the server in a process of its own, started again when an admin restarts it from
 * the console (ADR 0033). This is what `npm start` and the service run.
 */
const server = fileURLToPath(new URL('./server.ts', import.meta.url));
const log = (msg: string) => process.stdout.write(`${JSON.stringify({ level: 30, time: Date.now(), pid: process.pid, msg })}\n`);

process.exitCode = await supervise(server, { execArgv: process.execArgv, env: process.env, log });
