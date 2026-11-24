/**
 * Stands in for the `claude` executable in launcher tests: writes what it was given to
 * FAKE_CLAUDE_RECORD (from argv[2]), then answers like `claude --print --output-format json`.
 * The mode after the record file: `ok`, `fail` (an error result), or `sleep` (waits until it is killed).
 */
import { writeFileSync } from 'node:fs';

const [recordFile, mode, ...args] = process.argv.slice(2);
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk: string) => (prompt += chunk));
process.stdin.on('end', () => {
  writeFileSync(recordFile!, JSON.stringify({ args, env: process.env, cwd: process.cwd(), prompt }));
  if (mode === 'sleep') {
    setInterval(() => undefined, 1000);
    return;
  }
  if (mode === 'fail') {
    process.stdout.write(JSON.stringify({ type: 'result', subtype: 'error_max_budget_usd', is_error: true, session_id: 's-2', num_turns: 9 }) + '\n');
    process.exit(1);
  }
  process.stdout.write('{"type":"system","note":"progress lines come first"}\n');
  process.stdout.write(
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Asked the customer.', session_id: 's-1', total_cost_usd: 0.42, num_turns: 4 }) + '\n',
  );
});
