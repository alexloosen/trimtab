import { checkN8nHealth, checkSmtpConnection, GithubApi } from '@trimtab/connectors';
import {
  AGENT_RUNTIMES,
  DEFAULT_TENANT_ID,
  isActorId,
  RUNTIME_API_KEYS,
  RUNTIME_NAMES,
  ValidationError,
  type Actor,
  type AgentRuntime,
  type ConfigSource,
  type ConnectionTestResult,
  type GithubConfigUpdate,
  type GithubConfigView,
  type GithubTestRequest,
  type MailConfigUpdate,
  type MailConfigView,
  type MailTestRequest,
  type N8nActionTypeConfig,
  type N8nConfigUpdate,
  type N8nConfigView,
  type N8nTestRequest,
  type PipelineConfigUpdate,
  type PipelineConfigView,
  type PipelineRuleConfig,
  type RoleConfigUpdate,
  type RoleConfigView,
  type RuntimesConfigUpdate,
  type RuntimesConfigView,
  type TenantConfigOverview,
} from '@trimtab/core';
import type { Pipeline } from '@trimtab/pipeline';
import { parse, stringify } from 'yaml';
import { loadConfig, runtimeCommandOf, type Config } from '../config.ts';
import { checkImapConnection } from '../mail/imap-watcher.ts';
import { parseRole } from '../runner/roles.ts';
import type { AgentRunService } from './agent-run-service.ts';
import type { SettingsOverview, SettingsService, SettingUpdate, SettingView } from './settings-service.ts';
import type { SetupService } from './setup-service.ts';

export interface ConfigServiceOptions {
  tenantId: string;
  /** The effective active config for this tenant; null for an unconfigured non-default tenant. */
  config: Config | null;
  pipeline: Pipeline | null;
  publicUrl: string;
  anchorMinutes: number;
  /** Host env for reading read-only runtime command paths; never mutated or leaked. */
  env?: NodeJS.ProcessEnv;
}

function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error ? `${error.message}: ${error.cause.message}` : error.message;
}

function sourceOf(setting: SettingView | undefined, isDefaultTenant: boolean): ConfigSource {
  if (!setting) return 'none';
  if (setting.console) return 'console';
  if (setting.base !== null) return isDefaultTenant ? 'env' : 'file';
  return 'none';
}

function sectionSource(settings: readonly SettingView[], keys: readonly string[], isDefaultTenant: boolean): ConfigSource {
  const byKey = new Map(settings.map((item) => [item.key, item]));
  if (keys.some((key) => byKey.get(key)?.console)) return 'console';
  if (keys.some((key) => byKey.get(key)?.base !== null)) return isDefaultTenant ? 'env' : 'file';
  return 'none';
}

function settingText(settings: Map<string, SettingView>, key: string): string {
  const item = settings.get(key);
  if (!item) return '';
  if (item.console && 'value' in item.console) return item.console.value;
  return item.base ?? '';
}

function settingNumber(settings: Map<string, SettingView>, key: string): number | null {
  const raw = settingText(settings, key).trim();
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function settingBool(settings: Map<string, SettingView>, key: string): boolean | null {
  const raw = settingText(settings, key).trim();
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return null;
}

function parseN8nDocument(raw: string | null): {
  baseUrl: string;
  timeoutSeconds: number;
  types: N8nActionTypeConfig[];
  usesSecretReference: boolean;
  hasTokenReference: boolean;
} {
  if (!raw) return { baseUrl: '', timeoutSeconds: 30, types: [], usesSecretReference: false, hasTokenReference: false };
  try {
    const parsed: unknown = parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { baseUrl: '', timeoutSeconds: 30, types: [], usesSecretReference: false, hasTokenReference: false };
    }
    const doc = parsed as Record<string, unknown>;
    const types = Array.isArray(doc.types) ? (doc.types as N8nActionTypeConfig[]) : [];
    return {
      baseUrl: typeof doc.baseUrl === 'string' ? doc.baseUrl : '',
      timeoutSeconds: typeof doc.timeoutSeconds === 'number' && Number.isFinite(doc.timeoutSeconds) ? doc.timeoutSeconds : 30,
      types,
      usesSecretReference: typeof doc.secret === 'string' && doc.secret.trim() !== '',
      hasTokenReference: typeof doc.token === 'string' && doc.token.trim() !== '',
    };
  } catch {
    return { baseUrl: '', timeoutSeconds: 30, types: [], usesSecretReference: false, hasTokenReference: false };
  }
}

function serializeRoleMarkdown(fields: {
  description: string;
  tools: string[];
  allow: string[];
  workspace: boolean;
  runtime: AgentRuntime;
  model: string | null;
  instructions: string;
}): string {
  const meta: Record<string, unknown> = {
    description: fields.description.trim(),
    tools: fields.tools,
    ...(fields.allow.length > 0 ? { allow: fields.allow } : {}),
    ...(fields.workspace ? { workspace: true } : {}),
    ...(fields.runtime !== 'claude-code' ? { runtime: fields.runtime } : {}),
    ...(fields.model ? { model: fields.model } : {}),
  };
  return `---\n${stringify(meta).trim()}\n---\n${fields.instructions.trim()}\n`;
}

function serializeN8nYaml(input: {
  baseUrl: string;
  timeoutSeconds?: number | null;
  secretRef?: string | null;
  tokenRef?: string | null;
  types: N8nActionTypeConfig[];
}): string {
  const doc: Record<string, unknown> = {
    baseUrl: input.baseUrl.trim(),
    ...(input.secretRef ? { secret: input.secretRef } : {}),
    ...(input.tokenRef ? { token: input.tokenRef } : {}),
    ...(input.timeoutSeconds && input.timeoutSeconds !== 30 ? { timeoutSeconds: input.timeoutSeconds } : {}),
    types: input.types.map((spec) => ({
      type: spec.type,
      description: spec.description,
      target: spec.target,
      payload: spec.payload,
      webhook: spec.webhook,
      ...(spec.undo ? { undo: spec.undo } : {}),
      ...(spec.undoHow ? { undoHow: spec.undoHow } : {}),
      ...(spec.undoRestores !== undefined ? { undoRestores: spec.undoRestores } : {}),
      ...(spec.readOnly ? { readOnly: true } : {}),
    })),
  };
  return stringify(doc);
}

function serializePipelineYaml(input: {
  id: string;
  description?: string;
  maxRunsPerCase: number;
  maxUsdPerDay?: number | null;
  rules: PipelineRuleConfig[];
}): string {
  const doc: Record<string, unknown> = {
    id: input.id.trim(),
    ...(input.description?.trim() ? { description: input.description.trim() } : {}),
    maxRunsPerCase: input.maxRunsPerCase,
    ...(input.maxUsdPerDay !== undefined && input.maxUsdPerDay !== null ? { maxUsdPerDay: input.maxUsdPerDay } : {}),
    rules: input.rules.map((rule) => ({
      name: rule.name,
      stage: rule.stage,
      on: rule.on,
      ...(rule.when && Object.keys(rule.when).length > 0 ? { when: rule.when } : {}),
      ...(rule.propose ? { propose: rule.propose } : { run: rule.run, task: rule.task }),
    })),
  };
  return stringify(doc);
}

/**
 * Product-oriented configuration facade over SettingsService, SetupService, and the tenant's active
 * runtime configuration. Keeps environment variable names out of the Settings UI, enables dry-run
 * connection checks before saving, and returns freshly reloaded state after changes.
 */
export class ConfigService {
  readonly #setup: SetupService;
  readonly #settings: SettingsService;
  readonly #runs: AgentRunService;
  readonly #options: ConfigServiceOptions;

  constructor(setup: SetupService, settings: SettingsService, runs: AgentRunService, options: ConfigServiceOptions) {
    this.#setup = setup;
    this.#settings = settings;
    this.#runs = runs;
    this.#options = options;
  }

  async overview(): Promise<TenantConfigOverview> {
    const [settingsOverview, connectors] = await Promise.all([this.#settings.overview(), this.#setup.connectors()]);
    const byKey = new Map(settingsOverview.settings.map((item) => [item.key, item]));
    const isDefault = this.#options.tenantId === DEFAULT_TENANT_ID;
    const config = this.#options.config;
    const defaultWorkspace = loadConfig({}).runsDir.replace(/runs$/, 'workspaces');

    const mail = this.#mailView(byKey, settingsOverview, config, isDefault);
    const github = this.#githubView(byKey, settingsOverview, config, isDefault, defaultWorkspace);
    const n8n = this.#n8nView(byKey, settingsOverview, config, isDefault);
    const runtimes = this.#runtimesView(byKey, config, isDefault);
    const pipeline = this.#pipelineView(byKey, settingsOverview, isDefault);
    const roles = this.#rolesView(settingsOverview);

    return {
      mail,
      github,
      n8n,
      runtimes,
      pipeline,
      roles,
      variables: settingsOverview.variables,
      connectors,
      system: {
        tenantId: this.#options.tenantId,
        isDefaultTenant: isDefault,
        startedAt: this.#settings.startedAt.toISOString(),
        secretsEnabled: this.#settings.secretsEnabled,
        liveReload: this.#settings.liveReload,
        restartable: this.#settings.restartable,
        pendingRestart: settingsOverview.pending,
        publicUrl: this.#options.publicUrl,
        anchorMinutes: this.#options.anchorMinutes,
      },
    };
  }

  async updateMail(input: MailConfigUpdate, by: Actor): Promise<void> {
    const changes: SettingUpdate[] = [];
    if (input.smtp) {
      const s = input.smtp;
      if (s.enabled !== undefined) changes.push({ key: 'TRIMTAB_SMTP_ENABLED', value: s.enabled ? 'on' : 'off' });
      if (s.host !== undefined) changes.push({ key: 'TRIMTAB_SMTP_HOST', value: s.host.trim() || null });
      if (s.port !== undefined) changes.push({ key: 'TRIMTAB_SMTP_PORT', value: s.port === null ? null : String(s.port) });
      if (s.secure !== undefined) changes.push({ key: 'TRIMTAB_SMTP_SECURE', value: s.secure === null ? null : String(s.secure) });
      if (s.user !== undefined) changes.push({ key: 'TRIMTAB_SMTP_USER', value: s.user.trim() || null });
      if (s.password !== undefined) {
        if (s.password === null) changes.push({ key: 'TRIMTAB_SMTP_PASSWORD', value: null });
        else if (s.password !== '') changes.push({ key: 'TRIMTAB_SMTP_PASSWORD', value: s.password });
      }
      if (s.from !== undefined) changes.push({ key: 'TRIMTAB_MAIL_FROM', value: s.from.trim() || null });
      if (s.simulateAgents !== undefined) changes.push({ key: 'TRIMTAB_SIMULATE_MAIL', value: String(s.simulateAgents) });
    }
    if (input.imap) {
      const i = input.imap;
      if (i.enabled !== undefined) changes.push({ key: 'TRIMTAB_IMAP_ENABLED', value: i.enabled ? 'on' : 'off' });
      if (i.host !== undefined) changes.push({ key: 'TRIMTAB_IMAP_HOST', value: i.host.trim() || null });
      if (i.port !== undefined) changes.push({ key: 'TRIMTAB_IMAP_PORT', value: i.port === null ? null : String(i.port) });
      if (i.secure !== undefined) changes.push({ key: 'TRIMTAB_IMAP_SECURE', value: i.secure === null ? null : String(i.secure) });
      if (i.user !== undefined) changes.push({ key: 'TRIMTAB_IMAP_USER', value: i.user.trim() || null });
      if (i.password !== undefined) {
        if (i.password === null) changes.push({ key: 'TRIMTAB_IMAP_PASSWORD', value: null });
        else if (i.password !== '') changes.push({ key: 'TRIMTAB_IMAP_PASSWORD', value: i.password });
      }
      if (i.mailbox !== undefined) changes.push({ key: 'TRIMTAB_IMAP_MAILBOX', value: i.mailbox.trim() || null });
      if (i.draftsMailbox !== undefined) changes.push({ key: 'TRIMTAB_IMAP_DRAFTS_MAILBOX', value: i.draftsMailbox.trim() || null });
      if (i.pollSeconds !== undefined) changes.push({ key: 'TRIMTAB_MAIL_POLL_SECONDS', value: i.pollSeconds === null ? null : String(i.pollSeconds) });
      if (i.opensCases !== undefined) changes.push({ key: 'TRIMTAB_MAIL_CASES', value: i.opensCases ? 'on' : 'off' });
    }
    if (changes.length === 0) throw new ValidationError('Nothing to change');
    await this.#settings.update(changes, by);
  }

  async updateGithub(input: GithubConfigUpdate, by: Actor): Promise<void> {
    const changes: SettingUpdate[] = [];
    if (input.enabled !== undefined) changes.push({ key: 'TRIMTAB_GITHUB_ENABLED', value: input.enabled ? 'on' : 'off' });
    if (input.token !== undefined) {
      if (input.token === null) changes.push({ key: 'TRIMTAB_GITHUB_TOKEN', value: null });
      else if (input.token !== '') changes.push({ key: 'TRIMTAB_GITHUB_TOKEN', value: input.token });
    }
    if (input.repos !== undefined) {
      const cleaned = input.repos.map((repo) => repo.trim()).filter(Boolean);
      changes.push({ key: 'TRIMTAB_GITHUB_REPOS', value: cleaned.length > 0 ? cleaned.join(',') : null });
    }
    if (input.pollSeconds !== undefined) {
      changes.push({ key: 'TRIMTAB_GITHUB_POLL_SECONDS', value: input.pollSeconds === null ? null : String(input.pollSeconds) });
    }
    if (input.apiUrl !== undefined) changes.push({ key: 'TRIMTAB_GITHUB_API_URL', value: input.apiUrl.trim() || null });
    if (input.gitUrl !== undefined) changes.push({ key: 'TRIMTAB_GITHUB_GIT_URL', value: input.gitUrl.trim() || null });
    if (input.syncIssues !== undefined) changes.push({ key: 'TRIMTAB_GITHUB_ISSUES', value: input.syncIssues ? 'on' : 'off' });
    if (input.issueLabels !== undefined) {
      const cleaned = input.issueLabels.map((label) => label.trim()).filter(Boolean);
      changes.push({ key: 'TRIMTAB_GITHUB_ISSUE_LABELS', value: cleaned.length > 0 ? cleaned.join(',') : null });
    }
    if (changes.length === 0) throw new ValidationError('Nothing to change');
    await this.#settings.update(changes, by);
  }

  async updateN8n(input: N8nConfigUpdate, by: Actor): Promise<void> {
    const changes: SettingUpdate[] = [];
    if (input.enabled !== undefined) changes.push({ key: 'TRIMTAB_N8N_ENABLED', value: input.enabled ? 'on' : 'off' });
    if (input.secret !== undefined) {
      if (input.secret === null) changes.push({ key: 'TRIMTAB_N8N_SECRET', value: null });
      else if (input.secret !== '') changes.push({ key: 'TRIMTAB_N8N_SECRET', value: input.secret });
    }
    if (input.token !== undefined) {
      if (input.token === null) changes.push({ key: 'TRIMTAB_N8N_TOKEN', value: null });
      else if (input.token !== '') changes.push({ key: 'TRIMTAB_N8N_TOKEN', value: input.token });
    }

    if (input.rawYaml !== undefined) {
      changes.push({ key: 'doc:n8n', value: input.rawYaml });
    } else if (input.baseUrl !== undefined || input.types !== undefined || input.timeoutSeconds !== undefined) {
      const current = await this.#settings.overview();
      const existingRaw = current.n8n.console?.text ?? current.n8n.base?.text ?? null;
      const existingDoc = existingRaw ? (parse(existingRaw) as Record<string, unknown> | null) : null;
      const parsed = parseN8nDocument(existingRaw);
      const baseUrl = input.baseUrl !== undefined ? input.baseUrl : parsed.baseUrl;
      const types = input.types !== undefined ? input.types : parsed.types;
      const timeoutSeconds = input.timeoutSeconds !== undefined ? input.timeoutSeconds : parsed.timeoutSeconds;
      const secretRef = typeof existingDoc?.secret === 'string' ? existingDoc.secret : null;
      const tokenRef = typeof existingDoc?.token === 'string' ? existingDoc.token : null;
      if (baseUrl.trim() === '' && types.length === 0) {
        changes.push({ key: 'doc:n8n', value: null });
      } else {
        changes.push({
          key: 'doc:n8n',
          value: serializeN8nYaml({ baseUrl, timeoutSeconds, secretRef, tokenRef, types }),
        });
      }
    }

    if (changes.length === 0) throw new ValidationError('Nothing to change');
    await this.#settings.update(changes, by);
  }

  get #isolated(): boolean {
    return this.#runs.requiresIsolation || (this.#options.env ?? process.env).TRIMTAB_REQUIRE_ISOLATION === 'on';
  }

  async updateRuntimes(input: RuntimesConfigUpdate, by: Actor): Promise<void> {
    const changes: SettingUpdate[] = [];
    if (input.enabled !== undefined) {
      const picked = AGENT_RUNTIMES.filter((runtime) => input.enabled!.includes(runtime));
      changes.push({ key: 'TRIMTAB_RUNNER', value: picked.length > 0 ? picked.join(',') : 'off' });
    }
    if (input.apiKeys) {
      for (const runtime of AGENT_RUNTIMES) {
        const value = input.apiKeys[runtime];
        if (value === undefined) continue;
        if (value && this.#isolated) throw new ValidationError('Configure credentials on the isolated model proxy');
        const key = RUNTIME_API_KEYS[runtime].setting;
        if (value === null) changes.push({ key, value: null });
        else if (value !== '') changes.push({ key, value });
      }
    }
    if (input.limits) {
      if (input.limits.concurrency !== undefined) changes.push({ key: 'TRIMTAB_RUN_CONCURRENCY', value: String(input.limits.concurrency) });
      if (input.limits.timeoutMinutes !== undefined) changes.push({ key: 'TRIMTAB_RUN_TIMEOUT_MINUTES', value: String(input.limits.timeoutMinutes) });
      if (input.limits.maxBudgetUsd !== undefined) {
        changes.push({ key: 'TRIMTAB_RUN_MAX_USD', value: input.limits.maxBudgetUsd === null ? 'none' : String(input.limits.maxBudgetUsd) });
      }
    }
    if (changes.length === 0) throw new ValidationError('Nothing to change');
    await this.#settings.update(changes, by);
  }

  async updatePipeline(input: PipelineConfigUpdate, by: Actor): Promise<void> {
    const changes: SettingUpdate[] = [];
    if (input.enabled !== undefined) changes.push({ key: 'TRIMTAB_PIPELINE', value: input.enabled ? 'on' : 'off' });
    if (input.rawYaml !== undefined) {
      changes.push({ key: 'doc:pipeline', value: input.rawYaml });
    } else if (
      input.id !== undefined ||
      input.description !== undefined ||
      input.maxRunsPerCase !== undefined ||
      input.maxUsdPerDay !== undefined ||
      input.rules !== undefined
    ) {
      const active = this.#options.pipeline;
      const yaml = serializePipelineYaml({
        id: input.id ?? active?.id ?? 'custom',
        description: input.description ?? active?.description ?? '',
        maxRunsPerCase: input.maxRunsPerCase ?? active?.maxRunsPerCase ?? 12,
        maxUsdPerDay: input.maxUsdPerDay !== undefined ? input.maxUsdPerDay : (active?.maxUsdPerDay ?? null),
        rules:
          input.rules ??
          (active?.rules.map((rule) => ({
            name: rule.name,
            stage: rule.stage,
            on: rule.on,
            ...(Object.keys(rule.when).length > 0 ? { when: rule.when } : {}),
            ...(rule.propose ? { propose: rule.propose } : { run: rule.run, task: rule.task }),
          })) ?? []),
      });
      changes.push({ key: 'doc:pipeline', value: yaml });
    }
    if (changes.length === 0) throw new ValidationError('Nothing to change');
    await this.#settings.update(changes, by);
  }

  async upsertRole(id: string, input: RoleConfigUpdate, by: Actor): Promise<void> {
    if (!isActorId(id)) throw new ValidationError(`${id} is not a valid role id`);
    let markdown: string;
    if (input.rawMarkdown !== undefined) {
      markdown = input.rawMarkdown;
    } else {
      const current = this.#runs.roles().find((role) => role.id === id);
      const description = input.description ?? current?.description ?? '';
      const instructions = input.instructions ?? current?.instructions ?? '';
      markdown = serializeRoleMarkdown({
        description,
        tools: input.tools ?? current?.tools ?? [],
        allow: input.allow ?? current?.allow ?? [],
        workspace: input.workspace ?? current?.workspace ?? false,
        runtime: input.runtime ?? current?.runtime ?? 'claude-code',
        model: input.model !== undefined ? input.model : (current?.model ?? null),
        instructions,
      });
    }
    await this.#settings.update([{ key: `doc:role:${id}`, value: markdown }], by);
  }

  async deleteRole(id: string, by: Actor): Promise<void> {
    if (!isActorId(id)) throw new ValidationError(`${id} is not a valid role id`);
    await this.#settings.update([{ key: `doc:role:${id}`, value: null }], by);
  }

  /** Dry-run tests SMTP or IMAP using the supplied values merged with stored secrets, without saving. */
  async testMail(input: MailTestRequest): Promise<ConnectionTestResult> {
    const checkedAt = () => new Date().toISOString();
    const stored = await this.#settings.readStored();
    const active = this.#options.config;
    try {
      if (input.target === 'smtp') {
        const host = input.host?.trim() || active?.smtp?.host || stored.settings.TRIMTAB_SMTP_HOST || '';
        if (!host) throw new Error('Enter an SMTP server host first');
        const port = input.port ?? active?.smtp?.port ?? (input.secure ? 465 : 587);
        const secure = input.secure ?? (port === 465 ? true : (active?.smtp?.secure ?? false));
        const user = input.user !== undefined ? input.user.trim() || undefined : active?.smtp?.user;
        const password =
          input.password && input.password !== ''
            ? input.password
            : input.password === null
              ? undefined
              : (stored.settings.TRIMTAB_SMTP_PASSWORD ?? active?.smtp?.password);
        const detail = await checkSmtpConnection({ host, port, secure, user, password });
        return { ok: true, detail, checkedAt: checkedAt() };
      }
      const host = input.host?.trim() || active?.imap?.host || stored.settings.TRIMTAB_IMAP_HOST || '';
      if (!host) throw new Error('Enter an IMAP server host first');
      const secure = input.secure ?? active?.imap?.secure ?? true;
      const port = input.port ?? active?.imap?.port ?? (secure ? 993 : 143);
      const user = input.user?.trim() || active?.imap?.user || stored.settings.TRIMTAB_IMAP_USER || '';
      const password =
        input.password && input.password !== ''
          ? input.password
          : (stored.settings.TRIMTAB_IMAP_PASSWORD ?? active?.imap?.password ?? '');
      if (!user || !password) throw new Error('Enter an IMAP user and password first');
      const mailbox = input.mailbox?.trim() || active?.imap?.mailbox || 'INBOX';
      const detail = await checkImapConnection({ host, port, secure, user, password, mailbox });
      return { ok: true, detail, checkedAt: checkedAt() };
    } catch (error) {
      return { ok: false, detail: reasonOf(error), checkedAt: checkedAt() };
    }
  }

  /** Dry-run tests GitHub token push access on the supplied (or active) repositories, without saving. */
  async testGithub(input: GithubTestRequest): Promise<ConnectionTestResult> {
    const checkedAt = () => new Date().toISOString();
    const stored = await this.#settings.readStored();
    const active = this.#options.config?.github;
    try {
      const token =
        input.token && input.token !== ''
          ? input.token
          : (stored.settings.TRIMTAB_GITHUB_TOKEN ?? active?.token ?? '');
      if (!token) throw new Error('Enter a GitHub token first');
      const repos = (input.repos ?? active?.repos ?? []).map((repo) => repo.trim()).filter(Boolean);
      if (repos.length === 0) throw new Error('Enter at least one repository (owner/name)');
      const baseUrl = (input.apiUrl?.trim() || active?.apiUrl || 'https://api.github.com').replace(/\/$/, '');
      const api = new GithubApi({ token, baseUrl });
      const readOnly: string[] = [];
      for (const repo of repos) {
        if (!(await api.canPush(repo))) readOnly.push(repo);
      }
      if (readOnly.length > 0) throw new Error(`The token can't push to ${readOnly.join(', ')}`);
      return { ok: true, detail: `The token can push to ${repos.join(', ')}`, checkedAt: checkedAt() };
    } catch (error) {
      return { ok: false, detail: reasonOf(error), checkedAt: checkedAt() };
    }
  }

  /** Dry-run tests an n8n instance's /healthz endpoint, without saving. */
  async testN8n(input: N8nTestRequest): Promise<ConnectionTestResult> {
    const checkedAt = () => new Date().toISOString();
    try {
      const overview = await this.#settings.overview();
      const parsed = parseN8nDocument(overview.n8n.console?.text ?? overview.n8n.base?.text ?? null);
      const baseUrl = input.baseUrl?.trim() || parsed.baseUrl;
      if (!baseUrl) throw new Error('Enter an n8n instance URL first');
      const detail = await checkN8nHealth(baseUrl);
      return { ok: true, detail, checkedAt: checkedAt() };
    } catch (error) {
      return { ok: false, detail: reasonOf(error), checkedAt: checkedAt() };
    }
  }

  #mailView(byKey: Map<string, SettingView>, overview: SettingsOverview, config: Config | null, isDefault: boolean): MailConfigView {
    const smtpEnabled = settingText(byKey, 'TRIMTAB_SMTP_ENABLED') !== 'off';
    const imapEnabled = settingText(byKey, 'TRIMTAB_IMAP_ENABLED') !== 'off';
    const smtpPass = byKey.get('TRIMTAB_SMTP_PASSWORD');
    const imapPass = byKey.get('TRIMTAB_IMAP_PASSWORD');
    const fromText =
      settingText(byKey, 'TRIMTAB_MAIL_FROM') ||
      (config?.mailFrom ? (config.mailFrom.name ? `${config.mailFrom.name} <${config.mailFrom.address}>` : config.mailFrom.address) : '');
    return {
      smtp: {
        enabled: smtpEnabled && Boolean(config?.smtp),
        configured: Boolean(config?.smtp || settingText(byKey, 'TRIMTAB_SMTP_HOST')),
        source: sectionSource(
          overview.settings,
          ['TRIMTAB_SMTP_ENABLED', 'TRIMTAB_SMTP_HOST', 'TRIMTAB_SMTP_PORT', 'TRIMTAB_SMTP_SECURE', 'TRIMTAB_SMTP_USER', 'TRIMTAB_SMTP_PASSWORD', 'TRIMTAB_MAIL_FROM', 'TRIMTAB_SIMULATE_MAIL'],
          isDefault,
        ),
        host: settingText(byKey, 'TRIMTAB_SMTP_HOST') || config?.smtp?.host || '',
        port: settingNumber(byKey, 'TRIMTAB_SMTP_PORT') ?? config?.smtp?.port ?? null,
        secure: settingBool(byKey, 'TRIMTAB_SMTP_SECURE') ?? config?.smtp?.secure ?? null,
        user: settingText(byKey, 'TRIMTAB_SMTP_USER') || config?.smtp?.user || '',
        hasPassword: Boolean(smtpPass?.console || smtpPass?.base),
        passwordSource: sourceOf(smtpPass, isDefault),
        from: fromText,
        simulateAgents: settingBool(byKey, 'TRIMTAB_SIMULATE_MAIL') ?? config?.simulateMail ?? false,
      },
      imap: {
        enabled: imapEnabled && Boolean(config?.imap),
        configured: Boolean(config?.imap || settingText(byKey, 'TRIMTAB_IMAP_HOST')),
        source: sectionSource(
          overview.settings,
          ['TRIMTAB_IMAP_ENABLED', 'TRIMTAB_IMAP_HOST', 'TRIMTAB_IMAP_PORT', 'TRIMTAB_IMAP_SECURE', 'TRIMTAB_IMAP_USER', 'TRIMTAB_IMAP_PASSWORD', 'TRIMTAB_IMAP_MAILBOX', 'TRIMTAB_IMAP_DRAFTS_MAILBOX', 'TRIMTAB_MAIL_POLL_SECONDS', 'TRIMTAB_MAIL_CASES'],
          isDefault,
        ),
        host: settingText(byKey, 'TRIMTAB_IMAP_HOST') || config?.imap?.host || '',
        port: settingNumber(byKey, 'TRIMTAB_IMAP_PORT') ?? config?.imap?.port ?? null,
        secure: settingBool(byKey, 'TRIMTAB_IMAP_SECURE') ?? config?.imap?.secure ?? null,
        user: settingText(byKey, 'TRIMTAB_IMAP_USER') || config?.imap?.user || '',
        hasPassword: Boolean(imapPass?.console || imapPass?.base),
        passwordSource: sourceOf(imapPass, isDefault),
        mailbox: settingText(byKey, 'TRIMTAB_IMAP_MAILBOX') || config?.imap?.mailbox || 'INBOX',
        draftsMailbox: settingText(byKey, 'TRIMTAB_IMAP_DRAFTS_MAILBOX') || config?.draftsMailbox || 'Drafts',
        pollSeconds: settingNumber(byKey, 'TRIMTAB_MAIL_POLL_SECONDS') ?? config?.mailPollSeconds ?? 60,
        opensCases: settingText(byKey, 'TRIMTAB_MAIL_CASES') !== 'off',
      },
    };
  }

  #githubView(
    byKey: Map<string, SettingView>,
    overview: SettingsOverview,
    config: Config | null,
    isDefault: boolean,
    defaultWorkspace: string,
  ): GithubConfigView {
    const enabledFlag = settingText(byKey, 'TRIMTAB_GITHUB_ENABLED') !== 'off';
    const token = byKey.get('TRIMTAB_GITHUB_TOKEN');
    const reposRaw = settingText(byKey, 'TRIMTAB_GITHUB_REPOS');
    const repos = reposRaw
      ? reposRaw.split(',').map((r) => r.trim()).filter(Boolean)
      : [...(config?.github?.repos ?? [])];
    const labelsRaw = settingText(byKey, 'TRIMTAB_GITHUB_ISSUE_LABELS');
    const issueLabels = labelsRaw
      ? labelsRaw.split(',').map((label) => label.trim()).filter(Boolean)
      : [...(config?.github?.issueLabels ?? [])];
    const syncIssuesRaw = settingText(byKey, 'TRIMTAB_GITHUB_ISSUES');
    const syncIssues = syncIssuesRaw === 'on' ? true : syncIssuesRaw === 'off' ? false : (config?.github?.syncIssues ?? false);
    return {
      enabled: enabledFlag && Boolean(config?.github),
      configured: Boolean(config?.github || token?.console || token?.base),
      source: sectionSource(
        overview.settings,
        [
          'TRIMTAB_GITHUB_ENABLED',
          'TRIMTAB_GITHUB_TOKEN',
          'TRIMTAB_GITHUB_REPOS',
          'TRIMTAB_GITHUB_POLL_SECONDS',
          'TRIMTAB_GITHUB_API_URL',
          'TRIMTAB_GITHUB_GIT_URL',
          'TRIMTAB_GITHUB_ISSUES',
          'TRIMTAB_GITHUB_ISSUE_LABELS',
        ],
        isDefault,
      ),
      hasToken: Boolean(token?.console || token?.base),
      tokenSource: sourceOf(token, isDefault),
      repos,
      pollSeconds: settingNumber(byKey, 'TRIMTAB_GITHUB_POLL_SECONDS') ?? config?.github?.pollSeconds ?? 60,
      apiUrl: settingText(byKey, 'TRIMTAB_GITHUB_API_URL') || config?.github?.apiUrl || 'https://api.github.com',
      gitUrl: settingText(byKey, 'TRIMTAB_GITHUB_GIT_URL') || config?.github?.gitUrl || 'https://github.com',
      workspaceDir: config?.github?.workspaceDir ?? defaultWorkspace,
      syncIssues,
      issueLabels,
    };
  }

  #n8nView(byKey: Map<string, SettingView>, overview: SettingsOverview, config: Config | null, isDefault: boolean): N8nConfigView {
    const enabledFlag = settingText(byKey, 'TRIMTAB_N8N_ENABLED') !== 'off';
    const rawYaml = overview.n8n.console?.text ?? overview.n8n.base?.text ?? null;
    const parsed = parseN8nDocument(rawYaml);
    const directSecret = byKey.get('TRIMTAB_N8N_SECRET');
    const directToken = byKey.get('TRIMTAB_N8N_TOKEN');
    const source: ConfigSource = overview.n8n.console || directSecret?.console || byKey.get('TRIMTAB_N8N_ENABLED')?.console
      ? 'console'
      : overview.n8n.base
        ? 'file'
        : 'none';
    const hasSecret = Boolean(directSecret?.console || directSecret?.base || parsed.usesSecretReference);
    const secretSource: ConfigSource = directSecret?.console
      ? 'console'
      : directSecret?.base
        ? isDefault
          ? 'env'
          : 'file'
        : parsed.usesSecretReference
          ? 'file'
          : 'none';
    const hasToken = Boolean(directToken?.console || directToken?.base || parsed.hasTokenReference);
    const tokenSource: ConfigSource = directToken?.console
      ? 'console'
      : directToken?.base
        ? isDefault
          ? 'env'
          : 'file'
        : parsed.hasTokenReference
          ? 'file'
          : 'none';
    return {
      enabled: enabledFlag && Boolean(rawYaml) && (config?.n8nEnabled ?? true),
      configured: Boolean(rawYaml),
      source,
      baseUrl: parsed.baseUrl,
      hasSecret,
      secretSource,
      hasToken,
      tokenSource,
      timeoutSeconds: parsed.timeoutSeconds,
      types: parsed.types,
      rawYaml,
      baseFile: overview.n8n.base?.file ?? null,
      usesSecretReference: parsed.usesSecretReference && !directSecret?.console && !directSecret?.base,
    };
  }

  #runtimesView(byKey: Map<string, SettingView>, config: Config | null, isDefault: boolean): RuntimesConfigView {
    const accessMap = this.#runs.runtimeAccess();
    const runnerRaw = settingText(byKey, 'TRIMTAB_RUNNER');
    const enabledList: AgentRuntime[] =
      runnerRaw && runnerRaw !== 'off'
        ? (runnerRaw.split(',').map((item) => item.trim()).filter((item): item is AgentRuntime => (AGENT_RUNTIMES as readonly string[]).includes(item)))
        : (AGENT_RUNTIMES.filter((runtime) => accessMap.has(runtime)));
    const env = this.#options.env ?? process.env;
    const maxUsdRaw = settingText(byKey, 'TRIMTAB_RUN_MAX_USD').trim();
    const maxBudgetUsd =
      maxUsdRaw === 'none'
        ? null
        : maxUsdRaw !== '' && Number.isFinite(Number(maxUsdRaw))
          ? Number(maxUsdRaw)
          : (config?.runner?.maxBudgetUsd ?? 5);
    return {
      enabled: enabledList,
      ...(this.#isolated ? { isolated: true } : {}),
      providers: AGENT_RUNTIMES.map((id) => {
        const keySetting = byKey.get(RUNTIME_API_KEYS[id].setting);
        const access = accessMap.get(id) ?? null;
        return {
          id,
          name: RUNTIME_NAMES[id],
          enabled: enabledList.includes(id),
          available: access !== null,
          access,
          hasApiKey: Boolean(keySetting?.console || keySetting?.base),
          apiKeySource: sourceOf(keySetting, isDefault),
          command: config?.runner?.runtimes[id]?.command ?? runtimeCommandOf(id, env).command,
        };
      }),
      limits: {
        concurrency: settingNumber(byKey, 'TRIMTAB_RUN_CONCURRENCY') ?? config?.runner?.concurrency ?? 2,
        timeoutMinutes: settingNumber(byKey, 'TRIMTAB_RUN_TIMEOUT_MINUTES') ?? config?.runner?.timeoutMinutes ?? 30,
        maxBudgetUsd,
      },
    };
  }

  #pipelineView(byKey: Map<string, SettingView>, overview: SettingsOverview, isDefault: boolean): PipelineConfigView {
    const enabledFlag = settingText(byKey, 'TRIMTAB_PIPELINE') !== 'off' && (isDefault || settingText(byKey, 'TRIMTAB_PIPELINE') === 'on');
    const rawYaml = overview.pipeline.console?.text ?? overview.pipeline.base?.text ?? null;
    const active = this.#options.pipeline;
    const source: ConfigSource = overview.pipeline.console || byKey.get('TRIMTAB_PIPELINE')?.console
      ? 'console'
      : overview.pipeline.base
        ? 'file'
        : 'none';
    return {
      enabled: enabledFlag,
      active: Boolean(active && this.#runs.enabled),
      runnerRequired: enabledFlag && !this.#runs.enabled,
      source,
      id: active?.id ?? null,
      version: active?.version ?? null,
      description: active?.description ?? null,
      maxRunsPerCase: active?.maxRunsPerCase ?? null,
      maxUsdPerDay: active?.maxUsdPerDay ?? null,
      rules: active
        ? active.rules.map((rule) => ({
            name: rule.name,
            stage: rule.stage,
            on: rule.on,
            ...(Object.keys(rule.when).length > 0 ? { when: rule.when } : {}),
            ...(rule.propose ? { propose: rule.propose } : { run: rule.run, task: rule.task }),
          }))
        : [],
      rawYaml,
      baseFile: overview.pipeline.base?.file ?? null,
    };
  }

  #rolesView(overview: SettingsOverview): RoleConfigView[] {
    return overview.roles.map((entry) => {
      const rawMarkdown = entry.console?.text ?? entry.base?.text ?? '';
      const parsed = parseRole(entry.id, rawMarkdown);
      const source: RoleConfigView['source'] = entry.console && entry.base ? 'override' : entry.console ? 'console' : 'file';
      return {
        id: entry.id,
        source,
        baseFile: entry.base?.file ?? null,
        description: parsed.description,
        tools: parsed.tools,
        allow: parsed.allow,
        workspace: parsed.workspace,
        runtime: parsed.runtime,
        model: parsed.model,
        instructions: parsed.instructions,
        rawMarkdown,
      };
    });
  }
}
