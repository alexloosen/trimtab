#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { ImapFlow } from 'imapflow';
import { DEFAULT_TENANT_ID, type Actor, type Agent, type Role, type User } from '@trimtab/core';
import { Installation, type Pool } from '@trimtab/db';
import { shadowedRules, type Policy } from '@trimtab/policy';
import { anchorFileFor, describePolicyFile, loadConfig, loadInstallationConfig, loadPipeline, loadPolicy, parseAddress, pipelineFrom, type Config } from './config.ts';
import { resetDemo } from './demo-reset.ts';
import { SmtpMailer } from './mail/mailer.ts';
import { parseMail } from './mail/parse-mail.ts';
import { loadRoles } from './runner/roles.ts';
import { SecretBox } from './settings/secret-box.ts';
import { NOTHING_STORED, type StoredConfiguration } from './settings/stored.ts';
import { seedDemo } from './demo.ts';
import { checkedPolicy, createServices, FileAnchorSink, StoredPolicy, type AgentWithToken, type Services, type UserWithPassword } from './services/index.ts';
import { readStoredConfiguration } from './tenant-assembly.ts';
import { backupDatabase, rehearseRecovery, verifyRecovery } from './services/recovery-service.ts';
import { configForTenant } from './tenant-config.ts';
import { servicesForTenant } from './tenant-services.ts';

const USAGE = `Usage: trimtab <command>

Commands:
  db migrate                              Apply pending migrations to the shared schema and every tenant
  db backup <new-directory> <container>   Back up an offline installation and authenticate its recovery manifest
  db rehearse <directory>                 Restore, upgrade and verify in disposable local Postgres
  db verify-recovery <directory>          Check an offline, migrated installation against its backup
  tenant add <id> --name <name>           Add a tenant: its own schema, policy, people and audit log
  tenant list                             List the installation's tenants
  audit verify                            Check the hash chain and the anchors (exit code 1 if broken)
  audit anchor                            Anchor the newest entry now (the server also does it on a schedule)
  policy check                            Validate the policy file and print its version
  policy status                           Compare the active policy with the policy file
  policy history                          List the policy's versions, the active one first
  policy export [<file>]                  Write the active policy's source to a file, or print it
  policy propose --reason <text>          Propose the policy file as a change; a person approves it in the console
  policy activate --reason <text>         Make the policy file the active policy at once (setup and recovery)
  pipeline check                          Validate the pipeline file against the known events and roles
  secret-key                              Print a new key for TRIMTAB_SECRET_KEY, which encrypts secrets set in the console
  demo seed                               Add demo agents and cases from the reference pipeline
  demo reset --yes [--main]               Reset the end-to-end demo (a database ending in _demo, see docs/demo.md);
                                          --main also forces the demo repository's main back to its demo-start tag
  demo mail [--from <a>] [--subject <s>] [--case TT-n] <text>
                                          Send a mail as the customer to the watched mailbox (needs SMTP)
  demo inbox <address> [--mailbox <name>] Show the newest mails in a GreenMail mailbox, e.g. the customer's or Trimtab's Drafts
  agent add <id> [--description <text>]   Register an agent and print its token (shown once)
  agent list                              List agents and their status
  agent pause <id> --reason <text>        Refuse its tokens, stop its runs, hold its approved actions
  halt --reason <text>                    Stop everything: runs end, nothing starts or executes (kill switch)
  resume                                  Lift a halt; nothing is replayed
  pipeline pause --reason <text>          Stop the pipeline from starting runs
  pipeline resume                         Let the pipeline start runs again
  agent resume <id>                       Accept its tokens again and execute its held actions
  agent rotate <id>                       Issue a new token; the old one stops working
  user add <id> --name <name> --role <r>  Create a person's account (auditor, approver or admin); prints a password once
  user list                               List accounts
  user role <id> <role>                   Change a person's role
  user disable <id> | enable <id>         Block or unblock logging in; disabling ends all sessions
  user reset-password <id>                Set a new random password, printed once; ends all sessions
  case delete <id> [--force --reason <t>] Delete a case while preserving its audit log (--force discards external claims)

Database commands cover the entire installation. Use --tenant <id> for tenant-specific commands.

Day-to-day management happens in the console, including the first admin of a fresh installation
(with the setup code the server writes out) and the configuration. The CLI is for recovery; it needs
direct database access, and its changes are recorded as system:cli. Its checks read the files, not
what was set in the console.`;

/**
 * The actor recorded for changes made through the CLI. Whoever runs it has direct database access,
 * which is above every role in the console, so it is recorded as the system itself.
 */
const CLI: Actor = { type: 'system', id: 'cli' };

interface Context {
  services: Services;
  /** The pool of the tenant the command works on. */
  pool: Pool;
  installation: Installation;
  /** The configuration of the tenant the command works on (ADR 0023). */
  config: Config;
  /** Positional arguments after the command words. */
  args: string[];
  options: { description?: string; name?: string; role?: string; reason?: string; force?: boolean };
}

type Command = (context: Context) => Promise<number>;

function printToken({ agent, token }: AgentWithToken): void {
  console.log(`Token for agent ${agent.id} (shown only once, store it now):\n\n  ${token}\n`);
  console.log(`Agents send it as the header: Authorization: Bearer ${token.slice(0, 6)}…`);
}

function printPassword({ user, password }: UserWithPassword): void {
  console.log(`Password for ${user.id} (shown only once; they can change it in the console):\n\n  ${password}\n`);
}

/** Warns about rules that can never apply because an earlier one always does; they are probably a mistake. */
function printShadowedRules(policy: Policy): void {
  for (const hidden of shadowedRules(policy)) {
    console.warn(`Warning: rule ${hidden.index + 1} (${hidden.rule}) never applies: rule ${hidden.by} comes first and covers it.`);
  }
}

/** `2026-11-25 09:14` (UTC) from an ISO timestamp. */
function formatTime(iso: string): string {
  return iso.slice(0, 16).replace('T', ' ');
}

function formatUser(user: User): string {
  const login = user.lastLoginAt ? `last login ${formatTime(user.lastLoginAt)}` : 'never logged in';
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
  'case delete': async ({ services, args, options }) => {
    const id = requireId(args, 'trimtab case delete <id> [--force --reason <text>]');
    if (options.force && !options.reason?.trim()) {
      throw new UsageError('trimtab case delete <id> --force --reason <text>');
    }
    const deleted = await services.cases.delete(
      id,
      CLI,
      options.force ? { forceReason: options.reason!.trim() } : undefined,
    );
    const claimsNote = deleted.discardedClaims ? `, discarded ${deleted.discardedClaims} external claim(s)` : '';
    console.log(
      `Deleted case TT-${deleted.number} (${deleted.title}): ${deleted.deletedActions} action(s), ${deleted.deletedRuns} run(s), ${deleted.deletedMessages} message(s)${claimsNote}. Audit log preserved.`,
    );
    return 0;
  },
  'db migrate': async ({ installation }) => {
    const applied = Object.entries(await installation.migrate());
    if (applied.length === 0) console.log('Database is up to date.');
    for (const [schema, names] of applied) console.log(`Applied to ${schema}: ${names.join(', ')}`);
    return 0;
  },
  'tenant add': async ({ installation, args, options }) => {
    const id = requireId(args, 'trimtab tenant add <id> --name <name>');
    if (!options.name) throw new UsageError('trimtab tenant add <id> --name <name>');
    const tenant = await installation.createTenant({ id, name: options.name, by: CLI });
    // Its first policy is its policy file (its own, if tenants/<id>.yaml names one), as the server does (ADR 0018).
    const config = await configForTenant(tenant.id, process.env);
    const pool = installation.pool(tenant.id);
    const policy = await createServices(pool, new StoredPolicy(pool), { tenantId: tenant.id }).policyVersions.fromFile(
      await readFile(config.policyFile, 'utf8'),
      config.policyFile,
      CLI,
    );
    console.log(describePolicyFile(policy, config.policyFile));
    console.log(`Tenant ${tenant.id} (${tenant.name}) added. Work in it with --tenant ${tenant.id}, e.g. to add its first admin.`);
    return 0;
  },
  'tenant list': async ({ installation }) => {
    for (const tenant of await installation.tenants()) console.log(`${tenant.id.padEnd(20)} ${formatTime(tenant.createdAt)}  ${tenant.name}`);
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
  'demo seed': async ({ services, config }) => {
    const policy = await services.policyVersions.fromFile(await readFile(config.policyFile, 'utf8'), config.policyFile, CLI);
    console.log(describePolicyFile(policy, config.policyFile));
    const result = await seedDemo(services);
    console.log(
      `Registered ${result.agents} new agents; added ${result.cases} cases with ${result.actions} actions under ` +
        `${(await services.policy.current()).version}; ${result.queued} wait for approval.`,
    );
    return 0;
  },
  'policy status': async ({ services, config }) => {
    const active = await services.policyVersions.active();
    const file = await loadPolicy(config.policyFile);
    if (!active) {
      console.log(`No policy is active yet. The server activates ${config.policyFile} (${file.version}) when it starts.`);
      return 0;
    }
    console.log(`Active: ${active.version} (version ${active.seq}), activated ${formatTime(active.activatedAt)} by ${active.activatedBy.type}:${active.activatedBy.id}.`);
    console.log(
      active.version === file.version
        ? `${config.policyFile} holds the active policy.`
        : `${config.policyFile} differs (${file.version}) and is not applied; trimtab policy activate --reason <text> would activate it.`,
    );
    return 0;
  },
  'policy history': async ({ services }) => {
    const versions = await services.policyVersions.history();
    if (versions.length === 0) console.log('No policy is active yet.');
    for (const version of versions) {
      const by = `${version.activatedBy.type}:${version.activatedBy.id}`;
      console.log(`${String(version.seq).padStart(4)}  ${formatTime(version.activatedAt)}  ${version.version.padEnd(24)} ${by.padEnd(20)} ${version.reason}`);
    }
    return 0;
  },
  'policy export': async ({ services, args }) => {
    const active = await services.policyVersions.active();
    if (!active) throw new Error('No policy is active yet.');
    const [file] = args;
    if (!file) {
      process.stdout.write(active.source);
      return 0;
    }
    await writeFile(file, active.source, 'utf8');
    console.log(`Wrote ${active.version} (version ${active.seq}) to ${file}.`);
    return 0;
  },
  'policy propose': async ({ services, options, config }) => {
    if (!options.reason) throw new UsageError('trimtab policy propose --reason <text>   (proposes the policy file as a change)');
    const source = await readFile(config.policyFile, 'utf8');
    printShadowedRules(checkedPolicy(source));
    const action = await services.policyChanges.propose({ source, summary: options.reason, by: CLI });
    console.log(`Proposed ${config.policyFile} as a policy change (${action.riskTier}, ${action.status}); it waits in the console's inbox.`);
    return 0;
  },
  'policy activate': async ({ services, options, config }) => {
    if (!options.reason) throw new UsageError('trimtab policy activate --reason <text>   (activates the policy file)');
    const active = await services.policyVersions.active();
    const activated = await services.policyVersions.activate({
      source: await readFile(config.policyFile, 'utf8'),
      reason: options.reason,
      by: CLI,
      replaces: active?.seq ?? null,
    });
    console.log(`Activated ${activated.version} from ${config.policyFile} as version ${activated.seq}${active ? `, replacing ${active.version}` : ''}.`);
    console.log('Running servers apply it to the next decision; no restart needed.');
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
  'agent pause': async ({ services, args, options }) => {
    const id = requireId(args, 'trimtab agent pause <id> --reason <text>');
    if (!options.reason) throw new UsageError('trimtab agent pause <id> --reason <text>');
    const agent = await services.switches.pauseAgent(id, options.reason, CLI);
    console.log(`Agent ${agent.id} paused: its tokens are refused, its runs stopped and its approved actions held until it is resumed.`);
    return 0;
  },
  'agent resume': async ({ services, args }) => {
    const agent = await services.switches.resumeAgent(requireId(args, 'trimtab agent resume <id>'), CLI);
    console.log(`Agent ${agent.id} resumed.`);
    return 0;
  },
  halt: async ({ services, options }) => {
    if (!options.reason) throw new UsageError('trimtab halt --reason <text>');
    await services.switches.halt(options.reason, CLI);
    console.log('Trimtab is halted: runs stopped, nothing starts or executes, and what the policy would allow waits for a person.');
    console.log('Lift it with: trimtab resume');
    return 0;
  },
  resume: async ({ services }) => {
    await services.switches.resume(CLI);
    console.log('Trimtab runs again. Nothing was replayed: the inbox shows what waits.');
    return 0;
  },
  'pipeline pause': async ({ services, options }) => {
    if (!options.reason) throw new UsageError('trimtab pipeline pause --reason <text>');
    await services.switches.pausePipeline(options.reason, CLI);
    console.log('The pipeline is paused: it starts no runs, and rules that fire meanwhile are recorded as skipped.');
    return 0;
  },
  'pipeline resume': async ({ services }) => {
    await services.switches.resumePipeline(CLI);
    console.log('The pipeline starts runs again.');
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

async function storedForCli(tenantId: string, filesOnly: boolean): Promise<StoredConfiguration> {
  if (filesOnly) return NOTHING_STORED;
  const install = loadInstallationConfig();
  const installation = new Installation(install.databaseUrl);
  try {
    let box: SecretBox | null = null;
    if (process.env.TRIMTAB_SECRET_KEY) {
      box = new SecretBox(Buffer.from(process.env.TRIMTAB_SECRET_KEY, 'base64'));
    } else if (existsSync(install.secretKeyFile)) {
      box = new SecretBox(Buffer.from((await readFile(install.secretKeyFile, 'utf8')).trim(), 'base64'));
    }
    return await readStoredConfiguration(installation.pool(tenantId), tenantId, box);
  } catch {
    // Database unreachable or unmigrated yet: fall back cleanly to files & env.
    return NOTHING_STORED;
  } finally {
    await installation.end();
  }
}

async function run(argv: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      description: { type: 'string', short: 'd' },
      name: { type: 'string', short: 'n' },
      role: { type: 'string', short: 'r' },
      from: { type: 'string' },
      reason: { type: 'string' },
      tenant: { type: 'string', short: 't' },
      mailbox: { type: 'string' },
      subject: { type: 'string' },
      case: { type: 'string' },
      'files-only': { type: 'boolean' },
      force: { type: 'boolean' },
      yes: { type: 'boolean' },
      main: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const name = positionals.slice(0, 2).join(' ');
  const filesOnly = values['files-only'] === true;

  if (!values.help && (name === 'db backup' || name === 'db rehearse' || name === 'db verify-recovery')) {
    const [, , directory, container = ''] = positionals;
    if (!directory || Object.keys(values).length || (name === 'db backup' ? !container || positionals.length !== 4 : positionals.length !== 3)) {
      throw new UsageError(`trimtab ${name} <directory>${name === 'db backup' ? ' <container>' : ''}`);
    }
    if (name !== 'db rehearse' && !process.env.DATABASE_URL) throw new UsageError(`Set DATABASE_URL before running ${name}.`);
    const config = loadInstallationConfig();
    const { box } = await SecretBox.load(process.env.TRIMTAB_SECRET_KEY, config.secretKeyFile, 'require');
    const inputs = { directory, box, anchorFile: config.anchorFile };
    const result = name === 'db rehearse' ? await rehearseRecovery(inputs)
      : name === 'db verify-recovery' ? await verifyRecovery(inputs, config.databaseUrl)
      : await backupDatabase(inputs, config.databaseUrl, container);
    console.log(JSON.stringify(result));
    return 0;
  }

  if (name === 'demo reset') {
    if (!values.yes) throw new UsageError('trimtab demo reset --yes [--main]   (deletes all data in the _demo database)');
    const config = loadConfig();
    const { passwords } = await resetDemo({
      config,
      by: CLI,
      resetMain: values.main === true,
      log: (line) => console.log(line),
    });
    for (const [id, password] of Object.entries(passwords)) {
      console.log(`
Password for ${id} (shown only once):

  ${password}`);
    }
    console.log('');
    return 0;
  }

  if (name === 'demo mail') {
    const tenantId = values.tenant ?? DEFAULT_TENANT_ID;
    const config = await configForTenant(tenantId, process.env, undefined, await storedForCli(tenantId, filesOnly));
    const text = positionals.slice(2).join(' ').trim();
    if (!text) throw new UsageError('trimtab demo mail [--from <address>] [--subject <subject>] [--case TT-<n>] <text>');
    if (!config.smtp || !config.mailFrom) throw new Error('demo mail needs TRIMTAB_SMTP_HOST and TRIMTAB_MAIL_FROM');
    const from = parseAddress(values.from ?? 'Maria Keller <maria@example.com>');
    if (!from) throw new UsageError('--from must be an address like "Maria <maria@example.com>"');
    const reference = values.case ? `[${values.case.toUpperCase()}]` : '';
    const subject = values.subject ?? (reference ? `Re: ${reference}` : 'A question about the workout log');
    const mailer = new SmtpMailer(config.smtp, from);
    try {
      await mailer.send({
        to: config.mailFrom.address,
        subject: reference && !subject.includes(reference) ? `${subject} ${reference}` : subject,
        text,
        messageId: `${randomUUID()}@${from.address.split('@')[1]}`,
      });
    } finally {
      mailer.close();
    }
    console.log(`Sent "${subject}" from ${from.address} to ${config.mailFrom.address}.`);
    return 0;
  }

  if (name === 'demo inbox') {
    const tenantId = values.tenant ?? DEFAULT_TENANT_ID;
    const config = await configForTenant(tenantId, process.env, undefined, await storedForCli(tenantId, filesOnly));
    const address = requireId(positionals.slice(2), 'trimtab demo inbox <address> [--mailbox <name>]');
    if (!config.imap) throw new Error('demo inbox needs TRIMTAB_IMAP_HOST');
    // Trimtab's own mailbox with its account; anyone else's as GreenMail allows: the address as login and password.
    const own = address.toLowerCase() === config.mailFrom?.address.toLowerCase();
    const auth = own ? { user: config.imap.user, pass: config.imap.password } : { user: address, pass: address };
    const mailbox = values.mailbox ?? 'INBOX';
    const client = new ImapFlow({ ...config.imap, auth, logger: false });
    await client.connect();
    try {
      if (!(await client.list()).some((box) => box.path === mailbox)) {
        console.log(`No mailbox ${mailbox} for ${address}.`);
        return 0;
      }
      const lock = await client.getMailboxLock(mailbox);
      try {
        const uids = ((await client.search({ all: true }, { uid: true })) || []).slice(-5);
        if (uids.length === 0) console.log(`No mail in ${address}'s ${mailbox}.`);
        for (const uid of uids) {
          const fetched = await client.fetchOne(String(uid), { source: true }, { uid: true });
          if (!fetched || !fetched.source) continue;
          const mail = await parseMail(fetched.source);
          console.log(`--- ${mail.sentAt.toISOString().slice(0, 16).replace('T', ' ')} from ${mail.from.address}
Subject: ${mail.subject}

${mail.text.trim()}
`);
        }
      } finally {
        lock.release();
      }
    } finally {
      await client.logout();
    }
    return 0;
  }

  if (name === 'secret-key') {
    console.log(SecretBox.newKey());
    return 0;
  }

  if (name === 'policy check') {
    const config = await configForTenant(values.tenant ?? DEFAULT_TENANT_ID, process.env);
    const policy = checkedPolicy(await readFile(config.policyFile, 'utf8'));
    const agents = policy.agents ? `${Object.keys(policy.agents).length} agents with capabilities` : 'no capabilities (every agent may propose everything)';
    console.log(
      `${config.policyFile} is valid: ${policy.version}, ${policy.rules.length} rules, ${agents}, ${policy.budgets.length + policy.costBudgets.length} budgets, ${policy.breakers.length} breakers`,
    );
    printShadowedRules(policy);
    return 0;
  }

  if (name === 'pipeline check') {
    const tenantId = values.tenant ?? DEFAULT_TENANT_ID;
    const stored = await storedForCli(tenantId, filesOnly);
    const config = await configForTenant(tenantId, process.env, undefined, stored);
    if (!config.pipelineFile) {
      console.log('The pipeline is off (TRIMTAB_PIPELINE=off).');
      return 0;
    }
    const roles = await loadRoles(config.rolesDir, stored.documents.roles);
    const pipeline = stored.documents.pipeline
      ? pipelineFrom(stored.documents.pipeline, 'The pipeline set in the console', roles.keys())
      : await loadPipeline(config.pipelineFile, roles.keys());
    const source = stored.documents.pipeline ? 'Console pipeline' : config.pipelineFile;
    console.log(`${source} is valid: ${pipeline.version}, ${pipeline.rules.length} rules, at most ${pipeline.maxRunsPerCase} runs per case`);
    return 0;
  }

  const command = COMMANDS[name];
  if (!command || values.help) {
    console.log(USAGE);
    return name === '' || name === 'help' || values.help ? 0 : 2;
  }

  const install = loadInstallationConfig();
  const installation = new Installation(install.databaseUrl);
  const tenantId = values.tenant ?? DEFAULT_TENANT_ID;
  try {
    // Before the first migration there is no tenant list to check against; the default tenant always exists.
    if (tenantId !== DEFAULT_TENANT_ID) await installation.tenant(tenantId);
    const pool = installation.pool(tenantId);
    const services = servicesForTenant(installation, tenantId, { anchors: new FileAnchorSink(anchorFileFor(install.anchorFile, tenantId)) });
    const options = { description: values.description, name: values.name, role: values.role, reason: values.reason, force: values.force };
    const stored = name === 'db migrate' || filesOnly ? NOTHING_STORED : await storedForCli(tenantId, false);
    const tenantConfig = await configForTenant(tenantId, process.env, undefined, stored);
    return await command({ services, pool, installation, config: tenantConfig, args: positionals.slice(2), options });
  } finally {
    await installation.end();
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
