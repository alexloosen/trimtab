import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

/** The exit code with which the server asks its supervisor to start it again (ADR 0033). */
export const RESTART_EXIT_CODE = 75;

/** Set in the server's environment when a supervisor starts it, so it knows it may restart itself. */
export const SUPERVISED_VARIABLE = 'TRIMTAB_SUPERVISED';

/** How long a stopping server may take to anchor and close before it is killed. */
const STOP_GRACE_MS = 60_000;

/** The files that `--env-file` and `--env-file-if-exists` name among Node's arguments. */
export function envFilesOf(execArgv: readonly string[]): string[] {
  const files: string[] = [];
  execArgv.forEach((arg, index) => {
    const match = /^--env-file(?:-if-exists)?(?:=(.*))?$/.exec(arg);
    if (!match) return;
    const file = match[1] ?? execArgv[index + 1];
    if (file) files.push(file);
  });
  return files;
}

/**
 * The environment without what Node read from env files: the server is started with the same
 * arguments and reads them again, so a restart picks up an edited `.env`. Node doesn't let an env
 * file override a variable that is already set, so only values that still equal the file's are
 * removed; a variable the service manager set differently stays, and wins as before.
 */
export function environmentWithoutEnvFiles(
  env: NodeJS.ProcessEnv,
  execArgv: readonly string[],
  read: (file: string) => string | null = readIfExists,
): NodeJS.ProcessEnv {
  const result = { ...env };
  for (const file of envFilesOf(execArgv)) {
    const text = read(file);
    if (text === null) continue;
    for (const [name, value] of Object.entries(parseEnv(text))) {
      if (result[name] === value) delete result[name];
    }
  }
  return result;
}

function readIfExists(file: string): string | null {
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
}

export interface SuperviseOptions {
  /** Node's arguments for the server, e.g. `--env-file=.env`. */
  execArgv: readonly string[];
  env: NodeJS.ProcessEnv;
  /** Writes one line to the log. */
  log: (message: string) => void;
}

/**
 * Runs the server script in a child process and starts it again whenever it exits with
 * RESTART_EXIT_CODE, which it does when an admin restarts it from the console. Any other exit ends
 * the supervisor with the same code, so a crash is left to the service manager. Resolves with the
 * exit code once the server has stopped for good.
 */
export function supervise(script: string, { execArgv, env, log }: SuperviseOptions): Promise<number> {
  return new Promise((resolve) => {
    let stopping = false;
    // Compared with the files as Node read them when the supervisor started, not as they are now.
    const environment = { ...environmentWithoutEnvFiles(env, execArgv), [SUPERVISED_VARIABLE]: '1' };
    let child = start();

    function start() {
      const started = spawn(process.execPath, [...execArgv, script], {
        stdio: 'inherit',
        env: environment,
      });
      started.on('error', (error) => {
        log(`Could not start the server: ${error.message}`);
        resolve(1);
      });
      started.on('exit', (code, signal) => {
        if (code === RESTART_EXIT_CODE && !stopping) {
          log('Restarting the server');
          child = start();
          return;
        }
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
        resolve(code ?? (signal ? 1 : 0));
      });
      return started;
    }

    // Ctrl+C in a terminal and a Windows service's stop reach the server directly (it shares the
    // console); a signal sent to the supervisor alone is passed on where the platform has signals.
    function stop(signal: NodeJS.Signals) {
      if (stopping) return;
      stopping = true;
      if (process.platform !== 'win32') child.kill(signal);
      setTimeout(() => child.kill('SIGKILL'), STOP_GRACE_MS).unref();
    }
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  });
}
