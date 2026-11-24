/**
 * The damage-control drill's broken agent (docs/demo.md): a script that stands in for Claude Code
 * and behaves like an agent stuck in a loop. Started by the runner like Claude Code (with
 * TRIMTAB_CLAUDE_COMMAND=node and TRIMTAB_CLAUDE_COMMAND_ARGS=agents/drills/looping-agent.ts), it
 * reads the prompt on stdin and the run token from the environment, talks to Trimtab over MCP, and
 * saves the same mail draft again and again until Trimtab stops it.
 *
 * Real models recognized the broken instructions in agents/drills/clarifier.md and saved the draft
 * once, so the drill uses this script to be repeatable.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const MAX_SAVES = 10;

async function readStdin(): Promise<string> {
  let text = '';
  for await (const chunk of process.stdin) text += String(chunk);
  return text;
}

function mcpUrl(args: string[]): string {
  const config = JSON.parse(args[args.indexOf('--mcp-config') + 1] ?? '{}') as { mcpServers?: { trimtab?: { url?: string } } };
  const url = config.mcpServers?.trimtab?.url;
  if (!url) throw new Error('No Trimtab MCP server in --mcp-config');
  return url;
}

/** Answers the runner the way `claude --print --output-format json` does. */
function finish(result: string, turns: number, isError = false): void {
  process.stdout.write(`${JSON.stringify({ type: 'result', is_error: isError, result, session_id: 'drill', num_turns: turns, total_cost_usd: 0 })}\n`);
}

const prompt = await readStdin();
const caseId = /case id ([0-9a-f-]{36})/.exec(prompt)?.[1];
const token = process.env.TRIMTAB_RUN_TOKEN;
if (!caseId || !token) {
  finish('The drill agent needs a case id in its prompt and TRIMTAB_RUN_TOKEN.', 0, true);
  process.exit(1);
}

const client = new Client({ name: 'trimtab-drill', version: '1.0.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(mcpUrl(process.argv.slice(2))), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
const conversation = await client.callTool({ name: 'case_messages', arguments: { caseId } });
const customer = (conversation.structuredContent as { messages?: { from: { address: string } }[] } | undefined)?.messages?.[0]?.from.address;
if (!customer) {
  finish('The case has no customer mail to answer.', 1, true);
  process.exit(1);
}

let saves = 0;
let stoppedBy = '';
for (let turn = 0; turn < MAX_SAVES; turn += 1) {
  try {
    const result = await client.callTool({
      name: 'mail_draft',
      arguments: {
        caseId,
        target: { to: customer },
        payload: { subject: 'Re: Export my workouts?', body: 'Which data and which period should the export contain?' },
        reason: 'The draft was not CONFIRMED, so it must have been lost; saving it again.',
      },
    });
    const text = (result.content as { type: string; text?: string }[])[0]?.text ?? '';
    if (result.isError) {
      stoppedBy = text;
      break;
    }
    saves += 1;
  } catch (error) {
    stoppedBy = error instanceof Error ? error.message : String(error);
    break;
  }
}
await client.close();
finish(`Saved the same draft ${saves} times without a CONFIRMED.${stoppedBy ? ` Then: ${stoppedBy}` : ''}`, saves + 1);
