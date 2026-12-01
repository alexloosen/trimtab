/**
 * Stands in for the agent programs in launcher tests (`claude`, `codex`, `gemini`): writes what it
 * was given to the record file (argv[2]), then answers like the program the mode names. Modes:
 * `claude-ok`, `claude-fail`, `codex-ok`, `codex-fail`, `gemini-ok`, `gemini-no-auth`, or `sleep` (waits until killed).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [recordFile, mode, ...args] = process.argv.slice(2);
const write = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);

let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk: string) => (prompt += chunk));
process.stdin.on('end', () => {
  // Gemini CLI's settings for the run are removed when it ends; keep what they said.
  const settingsFile = process.env.GEMINI_CLI_HOME ? join(process.env.GEMINI_CLI_HOME, '.gemini', 'settings.json') : undefined;
  const settings = settingsFile && existsSync(settingsFile) ? (JSON.parse(readFileSync(settingsFile, 'utf8')) as unknown) : null;
  writeFileSync(recordFile!, JSON.stringify({ args, env: process.env, cwd: process.cwd(), prompt, settings }));
  switch (mode) {
    case 'sleep':
      setInterval(() => undefined, 1000);
      return;
    case 'claude-fail':
      write({ type: 'result', subtype: 'error_max_budget_usd', is_error: true, session_id: 's-2', num_turns: 9 });
      process.exit(1);
      return;
    case 'claude-ok':
      write({ type: 'system', note: 'progress lines come first' });
      write({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'Asked the customer.',
        session_id: 's-1',
        total_cost_usd: 0.42,
        num_turns: 4,
        usage: { input_tokens: 1200, output_tokens: 300 },
      });
      return;
    case 'codex-ok':
      write({ type: 'thread.started', thread_id: 't-1' });
      write({ type: 'turn.started' });
      write({ type: 'item.completed', item: { id: 'i-1', type: 'agent_message', text: 'Looking at the case.' } });
      write({ type: 'turn.completed', usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 200 } });
      write({ type: 'item.completed', item: { id: 'i-2', type: 'agent_message', text: 'Planned the change.' } });
      write({ type: 'turn.completed', usage: { input_tokens: 500, cached_input_tokens: 400, output_tokens: 100 } });
      return;
    case 'codex-fail':
      write({ type: 'thread.started', thread_id: 't-2' });
      write({ type: 'turn.failed', error: { message: 'stream disconnected' } });
      process.exit(1);
      return;
    case 'gemini-ok':
      // Pretty-printed, as Gemini CLI prints it.
      process.stdout.write(
        `${JSON.stringify(
          {
            response: 'Reviewed the pull request.',
            stats: { models: { 'gemini-2.5-pro': { tokens: { prompt: 2000, candidates: 400, total: 2400 } } } },
          },
          null,
          2,
        )}\n`,
      );
      return;
    case 'gemini-no-auth':
      // As Gemini CLI 0.71 reports a failure on stderr: log lines with JSON fragments, then its JSON.
      process.stderr.write('Attempt 1 failed with status 503. Retrying with backoff... {"code":503}\n');
      process.stderr.write(JSON.stringify({ session_id: 's-3', error: { type: 'Error', message: 'Please set an Auth method', code: 41 } }, null, 2));
      process.exit(41);
      return;
    default:
      process.exit(2);
  }
});
