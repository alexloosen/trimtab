import type { StoredSetting } from '@trimtab/db';
import { bindingOf, type SecretBox } from './secret-box.ts';

/** Documents set in the console instead of files (ADR 0031): the n8n action types, the pipeline, roles. */
export interface TenantDocuments {
  n8n: string | null;
  pipeline: string | null;
  /** Role definitions by id, as `agents/roles/<id>.md` would hold them; they replace files of the same id. */
  roles: Map<string, string>;
}

/** What a tenant's configuration set in the console says, secrets decrypted. */
export interface StoredConfiguration {
  /** Settings by environment name; they go over the environment or the tenant's file. */
  settings: Record<string, string>;
  /** Variables that files refer to as `${NAME}`. */
  variables: Record<string, string>;
  documents: TenantDocuments;
}

export const NOTHING_STORED: StoredConfiguration = { settings: {}, variables: {}, documents: { n8n: null, pipeline: null, roles: new Map() } };

/** Whether the console set anything for the tenant. */
export function isEmpty(stored: StoredConfiguration): boolean {
  const { documents } = stored;
  return Object.keys(stored.settings).length + Object.keys(stored.variables).length === 0 && !documents.n8n && !documents.pipeline && documents.roles.size === 0;
}

/**
 * Sorts a tenant's stored settings by what they are, decrypting secrets. Without a key, secrets
 * set in the console can't be read, and the server refuses to start rather than run without them.
 */
export function storedConfiguration(rows: readonly StoredSetting[], box: SecretBox | null, tenantId: string): StoredConfiguration {
  const stored: StoredConfiguration = { settings: {}, variables: {}, documents: { n8n: null, pipeline: null, roles: new Map() } };
  for (const row of rows) {
    let value: string;
    if (row.content.kind === 'plain') {
      value = row.content.value;
    } else {
      if (!box) throw new Error(`The secret ${row.key} was set in the console; set TRIMTAB_SECRET_KEY to the key it was saved with`);
      value = box.decrypt(row.content.bytes, bindingOf(tenantId, row.key));
    }
    if (row.key.startsWith('var:')) stored.variables[row.key.slice('var:'.length)] = value;
    else if (row.key === 'doc:n8n') stored.documents.n8n = value;
    else if (row.key === 'doc:pipeline') stored.documents.pipeline = value;
    else if (row.key.startsWith('doc:role:')) stored.documents.roles.set(row.key.slice('doc:role:'.length), value);
    else stored.settings[row.key] = value;
  }
  return stored;
}
