import { existsSync } from 'node:fs';
import { readFile, rename } from 'node:fs/promises';
import { GithubApi, GitWorkspace } from '@trimtab/connectors';
import { DEFAULT_TENANT_ID, type Actor } from '@trimtab/core';
import { ensureDatabase, Installation, wipeDatabase } from '@trimtab/db';
import { describePolicyFile, type Config } from './config.ts';
import { DEMO_AGENTS } from './demo.ts';
import { createServices, StoredPolicy } from './services/index.ts';

/** The tag in the demo repository that `--main` resets the default branch to. */
export const DEMO_START_TAG = 'demo-start';

export interface DemoResetOptions {
  config: Config;
  /** Who the audit log records for the setup. */
  by: Actor;
  /** Also force the demo repository's default branch back to the `demo-start` tag. */
  resetMain: boolean;
  log: (line: string) => void;
}

/** The demo's people: two admins, since a policy change needs a second person (ADR 0019). */
export const DEMO_ADMINS = [
  { id: 'admin', name: 'Demo admin' },
  { id: 'admin2', name: 'Second demo admin' },
] as const;

/**
 * Puts the end-to-end demo back to its start (docs/demo.md): an empty demo database with the
 * pipeline's agents and two admins, and a demo repository without agent branches or their pull
 * requests. Only works on a database whose name ends in `_demo`. Returns the admins' passwords.
 */
export async function resetDemo({ config, by, resetMain, log }: DemoResetOptions): Promise<{ passwords: Record<string, string> }> {
  if (!new URL(config.databaseUrl).pathname.endsWith('_demo')) {
    throw new Error('The demo reset only works on a database whose name ends in _demo; set DATABASE_URL accordingly (see docs/demo.md)');
  }
  if ((await ensureDatabase(config.databaseUrl)) === 'created') log(`Created the database ${new URL(config.databaseUrl).pathname.slice(1)}.`);

  const installation = new Installation(config.databaseUrl);
  // The demo runs in the default tenant, whose data is in the public schema (ADR 0021).
  const pool = installation.pool(DEFAULT_TENANT_ID);
  const passwords: Record<string, string> = {};
  try {
    await wipeDatabase(pool, '_demo');
    await installation.migrate();
    const services = createServices(pool, new StoredPolicy(pool));
    const policy = await services.policyVersions.fromFile(await readFile(config.policyFile, 'utf8'), config.policyFile, by);
    log(describePolicyFile(policy, config.policyFile));
    for (const [id, description] of Object.entries(DEMO_AGENTS)) await services.agents.register(id, description, by);
    // Agents started by Trimtab work with per-run tokens; the registered tokens are not needed.
    log(`Database reset; registered the agents ${Object.keys(DEMO_AGENTS).join(', ')}.`);
    for (const admin of DEMO_ADMINS) {
      passwords[admin.id] = (await services.users.create(admin.id, admin.name, 'admin', by)).password;
      if (config.mailFrom) {
        const email = `${admin.id}@${config.mailFrom.address.split('@')[1]}`;
        await services.users.setContact(admin.id, { email, notifyByEmail: true }, by);
        log(`Created the user ${admin.id}, notified by mail at ${email}.`);
      } else {
        log(`Created the user ${admin.id}.`);
      }
    }
  } finally {
    await installation.end();
  }

  // A fresh log doesn't match the old anchors; they are kept beside it, not deleted.
  if (existsSync(config.anchorFile)) {
    const aside = `${config.anchorFile}.before-reset-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    await rename(config.anchorFile, aside);
    log(`Moved the old audit anchors to ${aside}.`);
  }

  if (!config.github) {
    log('GitHub is not configured: the demo repository was left alone.');
    return { passwords };
  }
  const workspace = new GitWorkspace(config.github);
  const api = new GithubApi({ token: config.github.token, baseUrl: config.github.apiUrl });
  for (const repo of config.github.repos) {
    if ((await workspace.clone(repo)) === 'cloned') log(`Cloned ${repo} into ${workspace.workingCopyOf(repo)}.`);
    if (resetMain) {
      await workspace.forceDefaultBranchTo(repo, DEMO_START_TAG);
      log(`Reset the default branch of ${repo} to the tag ${DEMO_START_TAG}.`);
    }
    for (const pull of await api.listOpenPulls(repo)) {
      if (!pull.head.ref.startsWith('agent/')) continue;
      await api.closePull(repo, pull.number);
      log(`Closed ${repo}#${pull.number} (${pull.head.ref}).`);
    }
    for (const branch of await api.listBranches(repo, 'agent/')) {
      await api.deleteBranch(repo, branch);
      log(`Deleted the branch ${branch} on GitHub.`);
    }
    const local = await workspace.resetToRemote(repo);
    log(`The working copy of ${repo} is at the remote's default branch${local.length > 0 ? `; removed ${local.join(', ')}` : ''}.`);
  }
  return { passwords };
}
