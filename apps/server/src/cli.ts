#!/usr/bin/env node
import { parseArgs } from 'node:util';
import type { Actor, Agent } from '@trimtab/core';
import { createPool, migrate, type Pool } from '@trimtab/db';
import { loadConfig, loadPolicy } from './config.ts';
import { seedDemo } from './demo.ts';
import { createServices, type AgentWithToken, type Services } from './services/index.ts';

const USAGE = `Usage: trimtab <command>

Commands:
  db migrate                              Apply pending database migrations
  audit verify                            Check the audit log's hash chain (exit code 1 if broken)
  policy check                            Validate the policy file and print its version
  demo seed                               Add demo agents and cases from the reference pipeline
  agent add <id> [--description <text>]   Register an agent and print its token (shown once)
  agent list                              List agents and their status
  agent pause <id>                        Refuse the agent's token until it is resumed
  agent resume <id>                       Accept the agent's token again
  agent rotate <id>                       Issue a new token; the old one stops working`;

/** Who the audit log records for changes made through the CLI, until humans authenticate. */
const CLI: Actor = { type: 'system', id: 'cli' };

interface Context {
  services: Services;
  pool: Pool;
  /** Positional arguments after the command words. */
  args: string[];
  options: { description?: string };
}

type Command = (context: Context) => Promise<number>;

function printToken({ agent, token }: AgentWithToken): void {
  console.log(`Token for agent ${agent.id} (shown only once, store it now):\n\n  ${token}\n`);
  console.log(`Agents send it as the header: Authorization: Bearer ${token.slice(0, 6)}…`);
}

function formatAgent(agent: Agent): string {
  const token = agent.hasToken ? `token since ${agent.tokenCreatedAt?.slice(0, 10)}` : 'no token';
  return `${agent.id.padEnd(20)} ${agent.status.padEnd(7)} ${token.padEnd(24)} ${agent.description}`;
}

function requireId(args: string[], usage: string): string {
  const [id] = args;
  if (!id) throw new UsageError(usage);
  return id;
}

class UsageError extends Error {}

const COMMANDS: Record<string, Command> = {
  'db migrate': async ({ pool }) => {
    const applied = await migrate(pool);
    console.log(applied.length === 0 ? 'Database is up to date.' : `Applied: ${applied.join(', ')}`);
    return 0;
  },
  'audit verify': async ({ services }) => {
    const result = await services.audit.verify();
    if (result.ok) {
      console.log(`Audit log intact: ${result.checked} entries, last hash ${result.lastHash}`);
      return 0;
    }
    console.error(`Audit log BROKEN at entry ${result.seq}: ${result.reason} (${result.checked} entries intact before it)`);
    return 1;
  },
  'demo seed': async ({ services }) => {
    const result = await seedDemo(services);
    console.log(
      `Registered ${result.agents} new agents; added ${result.cases} cases with ${result.actions} actions under ` +
        `${services.actions.policy.version}; ${result.queued} wait for approval.`,
    );
    return 0;
  },
  'agent add': async ({ services, args, options }) => {
    const id = requireId(args, 'trimtab agent add <id> [--description <text>]');
    const created = await services.agents.register(id, options.description ?? '', CLI);
    console.log(`Agent ${created.agent.id} registered.`);
    printToken(created);
    return 0;
  },
  'agent list': async ({ services }) => {
    const agents = await services.agents.list();
    if (agents.length === 0) console.log('No agents registered. Add one with: trimtab agent add <id>');
    for (const agent of agents) console.log(formatAgent(agent));
    return 0;
  },
  'agent pause': async ({ services, args }) => {
    const agent = await services.agents.pause(requireId(args, 'trimtab agent pause <id>'), CLI);
    console.log(`Agent ${agent.id} paused: its token is refused until it is resumed.`);
    return 0;
  },
  'agent resume': async ({ services, args }) => {
    const agent = await services.agents.resume(requireId(args, 'trimtab agent resume <id>'), CLI);
    console.log(`Agent ${agent.id} resumed.`);
    return 0;
  },
  'agent rotate': async ({ services, args }) => {
    const rotated = await services.agents.rotateToken(requireId(args, 'trimtab agent rotate <id>'), CLI);
    console.log(`New token issued for ${rotated.agent.id}; the previous one no longer works.`);
    printToken(rotated);
    return 0;
  },
};

async function run(argv: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { description: { type: 'string', short: 'd' }, help: { type: 'boolean', short: 'h' } },
  });
  const name = positionals.slice(0, 2).join(' ');

  if (name === 'policy check') {
    const config = loadConfig();
    const policy = await loadPolicy(config.policyFile);
    console.log(`${config.policyFile} is valid: ${policy.version}, ${policy.rules.length} rules`);
    return 0;
  }

  const command = COMMANDS[name];
  if (!command || values.help) {
    console.log(USAGE);
    return name === '' || name === 'help' || values.help ? 0 : 2;
  }

  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  try {
    const services = createServices(pool, await loadPolicy(config.policyFile));
    return await command({ services, pool, args: positionals.slice(2), options: { description: values.description } });
  } finally {
    await pool.end();
  }
}

try {
  process.exitCode = await run(process.argv.slice(2));
} catch (error) {
  if (error instanceof UsageError) {
    console.error(`Usage: ${error.message}`);
    process.exitCode = 2;
  } else {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
