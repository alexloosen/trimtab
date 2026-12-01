import { ConflictError, DEFAULT_TENANT_ID, isActorId, PermissionError, ValidationError, type Actor } from '@trimtab/core';
import { listSettings, recordRestart, saveSettings, type Pool, type SettingChange, type StoredSetting } from '@trimtab/db';
import { isSecretKey, SETTINGS, settingDescriptor, VARIABLE_NAME, type SettingDescriptor } from '../settings/catalog.ts';
import { bindingOf, type SecretBox } from '../settings/secret-box.ts';
import { storedConfiguration, type StoredConfiguration } from '../settings/stored.ts';

/** What the environment or the tenant's file says, to show next to what the console set. */
export interface SettingsBaseline {
  /** Plain settings by name; secrets only say that they are set. */
  settings: Record<string, string>;
  secretsSet: string[];
  /** The documents' files: where they are and what they hold. */
  n8n: { file: string; text: string } | null;
  pipeline: { file: string; text: string } | null;
  roles: Map<string, string>;
}

export interface SettingsOptions {
  tenantId: string;
  /** Encrypts secrets; null without TRIMTAB_SECRET_KEY, and then secrets stay in the environment. */
  box: SecretBox | null;
  /** Builds the tenant's configuration as the server would at startup, and throws if it couldn't. */
  validate: (stored: StoredConfiguration) => Promise<void>;
  baseline: SettingsBaseline;
  /** When the running configuration was read: changes after it wait for a restart unless live reload is enabled. */
  startedAt: Date;
  /** Live-reloads this tenant in place after settings are saved; null falls back to requiring a restart. */
  reload?: (() => Promise<void>) | null;
  /** Stops the server so its supervisor starts it again (ADR 0033); null if nothing would start it again. */
  restart: (() => void) | null;
}

export const DEFAULT_SETTINGS_OPTIONS: Omit<SettingsOptions, 'tenantId'> = {
  box: null,
  validate: async () => undefined,
  baseline: { settings: {}, secretsSet: [], n8n: null, pipeline: null, roles: new Map() },
  startedAt: new Date(0),
  reload: null,
  restart: null,
};

/** Who changed something in the console, and when. */
interface Changed {
  changedBy: Actor;
  changedAt: string;
}

export interface SettingView extends SettingDescriptor {
  /** What the console set: the value, or for a secret only that it is set. */
  console: ({ value: string } | { secret: true }) & Changed | null;
  /** What the environment or the tenant's file says; for a secret, `set` or null. */
  base: string | null;
}

export interface DocumentView {
  console: ({ text: string } & Changed) | null;
  /** The file it would come from otherwise, and its text. */
  base: { file: string; text: string } | null;
}

export interface SettingsOverview {
  /** Whether secrets can be set here (TRIMTAB_SECRET_KEY is set). */
  secretsEnabled: boolean;
  /** Whether something was changed since the server read its configuration; it applies on restart. */
  pending: boolean;
  /** When the running server read its configuration; a new value means it restarted. */
  startedAt: string;
  /** Whether admins can restart the server here; if not, it is restarted the way it was started. */
  restartable: boolean;
  settings: SettingView[];
  variables: ({ name: string } & Changed)[];
  n8n: DocumentView;
  pipeline: DocumentView;
  roles: ({ id: string } & DocumentView)[];
}

/** A change from the console: a new value, or null to go back to the environment or the tenant's file. */
export interface SettingUpdate {
  key: string;
  value: string | null;
}

const changedOf = (row: StoredSetting): Changed => ({ changedBy: row.changedBy, changedAt: row.changedAt });

/**
 * Configuration set in the console (ADR 0031): over the environment or the tenant's file, secrets
 * encrypted, checked by building the whole configuration before anything is saved, and applied when
 * the server starts next.
 */
export class SettingsService {
  readonly #pool: Pool;
  readonly #options: SettingsOptions;
  /** Tracks whether any setting was added, changed, or removed since this instance loaded (covers deletions too). */
  #dirty = false;

  constructor(pool: Pool, options: SettingsOptions) {
    this.#pool = pool;
    this.#options = options;
  }

  get liveReload(): boolean {
    return Boolean(this.#options.reload);
  }

  get baseline(): SettingsBaseline {
    return this.#options.baseline;
  }

  get startedAt(): Date {
    return this.#options.startedAt;
  }

  get secretsEnabled(): boolean {
    return this.#options.box !== null;
  }

  get restartable(): boolean {
    return this.#options.restart !== null && this.#options.tenantId === DEFAULT_TENANT_ID;
  }

  /** Decrypted stored settings for server-side assembly and dry-run connection checks; never returned by APIs. */
  async readStored(): Promise<StoredConfiguration> {
    return storedConfiguration(await listSettings(this.#pool), this.#options.box, this.#options.tenantId);
  }

  async overview(): Promise<SettingsOverview> {
    const rows = await listSettings(this.#pool);
    const byKey = new Map(rows.map((row) => [row.key, row]));
    const { baseline } = this.#options;
    const documentOf = (key: string, base: DocumentView['base']): DocumentView => {
      const row = byKey.get(key);
      return { console: row && row.content.kind === 'plain' ? { text: row.content.value, ...changedOf(row) } : null, base };
    };
    const roleIds = new Set([...baseline.roles.keys(), ...rows.filter((row) => row.key.startsWith('doc:role:')).map((row) => row.key.slice('doc:role:'.length))]);
    return {
      secretsEnabled: this.#options.box !== null,
      pending: !this.liveReload && (this.#dirty || this.#pendingIn(rows) > 0),
      startedAt: this.#options.startedAt.toISOString(),
      restartable: this.restartable,
      settings: SETTINGS.map((descriptor) => {
        const row = byKey.get(descriptor.key);
        const secret = descriptor.kind.type === 'secret';
        return {
          ...descriptor,
          console: row ? { ...(row.content.kind === 'plain' ? { value: row.content.value } : { secret: true as const }), ...changedOf(row) } : null,
          base: secret ? (baseline.secretsSet.includes(descriptor.key) ? 'set' : null) : (baseline.settings[descriptor.key] ?? null),
        };
      }),
      variables: rows.filter((row) => row.key.startsWith('var:')).map((row) => ({ name: row.key.slice('var:'.length), ...changedOf(row) })),
      n8n: documentOf('doc:n8n', baseline.n8n),
      pipeline: documentOf('doc:pipeline', baseline.pipeline),
      roles: [...roleIds].sort().map((id) => {
        const file = baseline.roles.get(id);
        return { id, ...documentOf(`doc:role:${id}`, file === undefined ? null : { file: `${id}.md`, text: file }) };
      }),
    };
  }

  /** Saves the changes together, if the configuration they make would start; audited as `setting.changed`. */
  async update(updates: readonly SettingUpdate[], by: Actor): Promise<SettingsOverview> {
    if (updates.length === 0) throw new ValidationError('Nothing to change');
    for (const update of updates) this.#check(update);
    const rows = await listSettings(this.#pool);
    const next = new Map(rows.map((row) => [row.key, row]));
    const changes: SettingChange[] = updates.map((update) => ({ key: update.key, content: this.#contentOf(update) }));
    for (const change of changes) {
      if (change.content === null) next.delete(change.key);
      else next.set(change.key, { key: change.key, content: change.content, changedBy: by, changedAt: new Date().toISOString() });
    }
    try {
      await this.#options.validate(storedConfiguration([...next.values()], this.#options.box, this.#options.tenantId));
    } catch (error) {
      throw new ValidationError(`Not saved, the server could not start with it: ${error instanceof Error ? error.message : String(error)}`);
    }
    await saveSettings(this.#pool, changes, by);
    if (this.#options.reload) {
      await this.#options.reload();
    } else {
      this.#dirty = true;
    }
    return this.overview();
  }

  /**
   * Restarts the whole server, every tenant's runs included, so that installation updates apply;
   * audited as `server.restart_requested`. Restricted to the default tenant's admins so one tenant
   * cannot disrupt another tenant's runs.
   */
  async restart(by: Actor): Promise<void> {
    if (this.#options.tenantId !== DEFAULT_TENANT_ID) {
      throw new PermissionError('Only administrators of the default tenant may restart the server installation');
    }
    const { restart } = this.#options;
    if (!restart) throw new ConflictError('This server was not started with npm start or as a service, so it can only be restarted the way it was started');
    const pending = this.liveReload ? 0 : Math.max(this.#pendingIn(await listSettings(this.#pool)), this.#dirty ? 1 : 0);
    await recordRestart(this.#pool, by, pending);
    restart();
  }

  /** How many settings changed since the server read its configuration. */
  #pendingIn(rows: readonly StoredSetting[]): number {
    return rows.filter((row) => new Date(row.changedAt) > this.#options.startedAt).length;
  }

  /** Whether the key and value are something the console may set. */
  #check({ key, value }: SettingUpdate): void {
    if (key.startsWith('var:')) {
      const name = key.slice('var:'.length);
      if (!VARIABLE_NAME.test(name) || name.startsWith('TRIMTAB_')) throw new ValidationError(`${name} is not a variable name like ACME_N8N_SECRET`);
    } else if (key.startsWith('doc:role:')) {
      if (!isActorId(key.slice('doc:role:'.length))) throw new ValidationError(`${key.slice('doc:role:'.length)} is not a valid role id`);
    } else if (key !== 'doc:n8n' && key !== 'doc:pipeline') {
      const descriptor = settingDescriptor(key);
      if (!descriptor) throw new ValidationError(`${key} can't be set in the console`);
      if (value !== null) assertFits(descriptor, value);
    }
    if (value !== null && isSecretKey(key) && value === '') throw new ValidationError(`${key} needs a value; remove it instead`);
    if (value !== null && isSecretKey(key) && !this.#options.box) {
      throw new ValidationError('Secrets can only be set in the console once the server has TRIMTAB_SECRET_KEY; until then they stay in its environment');
    }
  }

  #contentOf({ key, value }: SettingUpdate): SettingChange['content'] {
    if (value === null) return null;
    if (!isSecretKey(key)) return { kind: 'plain', value };
    // #check made sure there is a box for secrets.
    const box = this.#options.box as SecretBox;
    return { kind: 'encrypted', bytes: box.encrypt(value, bindingOf(this.#options.tenantId, key)) };
  }
}

function assertFits(descriptor: SettingDescriptor, value: string): void {
  const { kind } = descriptor;
  if (kind.type === 'number' && value !== '' && !(Number.isFinite(Number(value)) && Number(value) > 0)) {
    throw new ValidationError(`${descriptor.label} must be a positive number`);
  }
  if (kind.type === 'choice' && !kind.options.includes(value)) throw new ValidationError(`${descriptor.label} must be one of ${kind.options.join(', ')}`);
  if (kind.type === 'set' && value !== kind.none) {
    const unknown = value.split(',').map((item) => item.trim()).filter((item) => !kind.options.includes(item));
    if (unknown.length > 0) throw new ValidationError(`${descriptor.label}: ${unknown.join(', ')} is not one of ${kind.options.join(', ')}`);
  }
}
