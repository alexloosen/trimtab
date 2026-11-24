#!/usr/bin/env node
import { parseArgs } from 'node:util';
import type { Actor, Agent, Role, User } from '@trimtab/core';
import { createPool, migrate, type Pool } from '@trimtab/db';
import { loadConfig, loadPipeline, loadPolicy } from './config.ts';
import { loadRoles } from './runner/roles.ts';
import { seedDemo } from './demo.ts';
import { createServices, FileAnchorSink, type AgentWithToken, type Services, type UserWithPassword } from './services/index.ts';

const USAGE = `Usage: trimtab <command>

Commands:
  db migrate                              Apply pending database migrations
  audit verify                            Check the hash chain and the anchors (exit code 1 if broken)
  audit anchor                            Anchor the newest entry now (the server also does it on a schedule)
  policy check                            Validate the policy file and print its version
  pipeline check                          Validate the pipeline file against the known events and roles
  demo seed                               Add demo agents and cases from the reference pipeline
  agent add <id> [--description <text>]   Register an agent and print its token (shown once)
  agent list                              List agents and their status
  agent pause <id>                        Refuse the agent's token until it is resumed
  agent resume <id>                       Accept the agent's token again
  agent rotate <id>                       Issue a new token; the old one stops working
  user add <id> --name <name> --role <r>  Create a person's account (auditor, approver or admin); prints a password once
  user list                               List accounts
  user role <id> <role>                   Change a person's role
  user disable <id> | enable <id>         Block or unblock logging in; disabling ends all sessions
  user reset-password <id>                Set a new random password, printed once; ends all sessions

Day-to-day management happens in the console. The CLI is for setting up the first admin and for
recovery; it needs direct database access, and its changes are recorded as system:cli.`;

/**
 * The actor recorded for changes made through the CLI. Whoever runs it has direct database access,
 * which is above every role in the console, so it is recorded as the system itself.
 */
const CLI: Actor = { type: 'system', id: 'cli' };

interface Context {
  services: Services;
  pool: Pool;
  /** Positional arguments after the command words. */
  args: string[];
  options: { description?: string; name?: string; role?: string };
}

type Command = (context: Context) => Promise<number>;

function printToken({ agent, token }: AgentWithToken): void {
  console.log(`Token for agent ${agent.id} (shown only once, store it now):\n\n  ${token}\n`);
  console.log(`Agents send it as the header: Authorization: Bearer ${token.slice(0, 6)}…`);
}

function printPassword({ user, password }: UserWithPassword): void {
  console.log(`Password for ${user.id} (shown only once; they can change it in the console):\n\n  ${password}\n`);
}

function formatUser(user: User): string {
  const login = user.lastLoginAt ? `last login ${user.lastLoginAt.slice(0, 16).replace('T', ' ')}` : 'never logged in';
  return `${user.id.padEnd(20)} ${user.role.padEnd(9)} ${user.status.padEnd(9)} ${login.padEnd(28)} ${user.displayName}`;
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
      console.log(
        result.latestAnchor
          ? `Matches all ${result.anchorsChecked} anchors in ${services.audit.anchorLocation}; the newest covers entry ${result.latestAnchor.seq} (${result.latestAnchor.anchoredAt}).`
          : `No anchors yet in ${services.audit.anchorLocation}: cut-off newest entries could go unnoticed. Run "trimtab audit anchor".`,
      );
      return 0;
    }
    console.error(`Audit log BROKEN at entry ${result.seq}: ${result.reason} (${result.checked} entries checked)`);
    return 1;
  },
  'audit anchor': async ({ services }) => {
    const anchor = await services.audit.anchorNow();
    console.log(
      anchor
        ? `Anchored entry ${anchor.seq} (${anchor.hash}) in ${services.audit.anchorLocation}.`
        : 'Nothing new to anchor: the newest entry is anchored already (or the log is empty).',
    );
    return 0;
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
  'user add': async ({ services, args, options }) => {
    const usage = 'trimtab user add <id> --name <display name> --role <auditor|approver|admin>';
    const id = requireId(args, usage);
    if (!options.name || !options.role) throw new UsageError(usage);
    const created = await services.users.create(id, options.name, options.role as Role, CLI);
    console.log(`User ${created.user.id} (${created.user.role}) created.`);
    printPassword(created);
    return 0;
  },
  'user list': async ({ services }) => {
    const users = await services.users.list();
    if (users.length === 0) console.log('No users yet. Create the first admin with: trimtab user add <id> --name <name> --role admin');
    for (const user of users) console.log(formatUser(user));
    return 0;
  },
  'user role': async ({ services, args }) => {
    const usage = 'trimtab user role <id> <auditor|approver|admin>';
    const [id, role] = args;
    if (!id || !role) throw new UsageError(usage);
    const user = await services.users.changeRole(id, role as Role, CLI);
    console.log(`${user.id} is now ${user.role}.`);
    return 0;
  },
  'user disable': async ({ services, args }) => {
    const user = await services.users.disable(requireId(args, 'trimtab user disable <id>'), CLI);
    console.log(`${user.id} is disabled; their sessions have ended.`);
    return 0;
  },
  'user enable': async ({ services, args }) => {
    const user = await services.users.enable(requireId(args, 'trimtab user enable <id>'), CLI);
    console.log(`${user.id} can log in again.`);
    return 0;
  },
  'user reset-password': async ({ services, args }) => {
    const reset = await services.users.resetPassword(requireId(args, 'trimtab user reset-password <id>'), CLI);
    console.log(`New password set for ${reset.user.id}; their sessions have ended.`);
    printPassword(reset);
    return 0;
  },
};

async function run(argv: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      description: { type: 'string', short: 'd' },
      name: { type: 'string', short: 'n' },
      role: { type: 'string', short: 'r' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const name = positionals.slice(0, 2).join(' ');

  if (name === 'policy check') {
    const config = loadConfig();
    const policy = await loadPolicy(config.policyFile);
    const agents = policy.agents ? `${Object.keys(policy.agents).length} agents with capabilities` : 'no capabilities (every agent may propose everything)';
    console.log(`${config.policyFile} is valid: ${policy.version}, ${policy.rules.length} rules, ${agents}, ${policy.budgets.length} budgets`);
    return 0;
  }

  if (name === 'pipeline check') {
    const config = loadConfig();
    if (!config.pipelineFile) {
      console.log('The pipeline is off (TRIMTAB_PIPELINE=off).');
      return 0;
    }
    const roles = await loadRoles(config.rolesDir);
    const pipeline = await loadPipeline(config.pipelineFile, roles.keys());
    console.log(`${config.pipelineFile} is valid: ${pipeline.version}, ${pipeline.rules.length} rules, at most ${pipeline.maxRunsPerCase} runs per case`);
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
    const services = createServices(pool, await loadPolicy(config.policyFile), { anchors: new FileAnchorSink(config.anchorFile) });
    const options = { description: values.description, name: values.name, role: values.role };
    return await command({ services, pool, args: positionals.slice(2), options });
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
