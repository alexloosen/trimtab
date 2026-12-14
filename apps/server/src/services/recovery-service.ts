import { createHash } from 'node:crypto';
import { mkdir, open, readFile, rm, rmdir, writeFile, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { ConflictError, DEFAULT_TENANT_ID } from '@trimtab/core';
import { Installation, listSettings, recoverySummary } from '@trimtab/db';
import { anchorFileFor } from '../config.ts';
import { dumpPostgres, withRecoveryDatabase } from '../recovery-postgres.ts';
import type { SecretBox } from '../settings/secret-box.ts';
import { storedConfiguration } from '../settings/stored.ts';
import { FileAnchorSink } from './anchor-sinks.ts';
import { AuditService } from './audit-service.ts';

const MANIFEST_BINDING = 'trimtab/recovery/v1';

interface RecoveryInputs {
  directory: string;
  box: SecretBox;
  anchorFile: string;
}

async function offline<T>(url: string, work: (db: Installation) => Promise<T>): Promise<T> {
  const db = new Installation(url);
  let lost: Error | undefined;
  try {
    await db.acquireOwnership(error => { lost = error; });
    const result = await work(db);
    if (lost) throw lost;
    return result;
  } finally {
    await db.end();
  }
}

async function checksum(archive: FileHandle): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of archive.createReadStream({ start: 0, autoClose: false })) hash.update(chunk);
  return hash.digest('hex');
}

async function inspectTenant(db: Installation, id: string, inputs: RecoveryInputs) {
  const pool = db.pool(id);
  const anchors = new FileAnchorSink(anchorFileFor(inputs.anchorFile, id));
  const status = await new AuditService(pool, anchors).verify();
  if (!status.ok) throw new ConflictError(`Tenant ${id} failed audit verification at entry ${status.seq}.`);
  if (status.latestAnchor?.seq !== status.lastSeq) {
    throw new ConflictError(`Tenant ${id} needs an independent anchor covering entry ${status.lastSeq}.`);
  }
  const settings = await listSettings(pool);
  try {
    storedConfiguration(settings, inputs.box, id);
  } catch {
    throw new ConflictError(`Tenant ${id} could not decrypt its settings. Check the original settings key.`);
  }
  // Match the exact independently held anchor history and the stored bytes, including ciphertext.
  const fingerprint = createHash('sha256').update(JSON.stringify([await anchors.readAll(), settings])).digest('hex');
  return {
    id, lastSeq: status.lastSeq, lastHash: status.lastHash, anchorsChecked: status.anchorsChecked,
    encryptedSettings: settings.filter(setting => setting.content.kind === 'encrypted').length,
    ...await recoverySummary(pool), fingerprint,
  };
}

async function inspect(db: Installation, inputs: RecoveryInputs) {
  const history = await db.migrationHistory();
  const applied = Object.fromEntries(Object.entries(history).map(([schema, value]) => [schema, value.applied]));
  const tenants = [];
  for (const { id } of await db.tenants()) tenants.push(await inspectTenant(db, id, inputs));
  if (!tenants.some(tenant => tenant.id === DEFAULT_TENANT_ID)) throw new ConflictError('Missing default tenant.');
  return { tenants, applied, current: Object.values(history).every(schema => !schema.pending.length) };
}

type Inspection = Awaited<ReturnType<typeof inspect>>;
interface Manifest {
  format: 1;
  createdAt: string;
  sha256: string;
  tenants: Inspection['tenants'];
  applied: Inspection['applied'];
}

function compare(actual: Inspection, expected: Pick<Manifest, 'tenants' | 'applied'>, stage: 'original' | 'upgraded') {
  if (!isDeepStrictEqual(actual.tenants, expected.tenants)) {
    throw new ConflictError('The tenant data, settings or independent anchors differ from the backup.');
  }
  if (stage === 'upgraded' && !actual.current) {
    throw new ConflictError('Pending migrations. Upgrade the restored database before resuming workers.');
  }
  for (const [schema, before] of Object.entries(expected.applied)) {
    const after = actual.applied[schema];
    if (after && isDeepStrictEqual(stage === 'original' ? after : after.slice(0, before.length), before)) continue;
    throw new ConflictError('The migration history differs from the backup.');
  }
}

function report(manifest: Manifest) {
  const tenants = manifest.tenants.map(({ id, lastSeq, anchorsChecked, encryptedSettings, cases, actions, queued, policyVersions }) =>
    ({ id, lastSeq, anchorsChecked, encryptedSettings, cases, actions, queued, policyVersions }));
  return { createdAt: manifest.createdAt, sha256: manifest.sha256, tenants };
}

export async function backupDatabase(inputs: RecoveryInputs, url: string, container: string) {
  const dump = join(inputs.directory, 'database.dump');
  const manifestFile = join(inputs.directory, 'manifest.enc');
  let created = false;
  try {
    const manifest = await offline(url, async (db): Promise<Manifest> => {
      const { tenants, applied } = await inspect(db, inputs);
      await mkdir(inputs.directory, { mode: 0o700 });
      created = true;
      await db.withBackupSnapshot(source => dumpPostgres(container, url, source, dump));
      compare(await inspect(db, inputs), { tenants, applied }, 'original');
      const archive = await open(dump, 'r');
      try {
        return { format: 1, createdAt: new Date().toISOString(), sha256: await checksum(archive), tenants, applied };
      } finally {
        await archive.close();
      }
    });
    // The authenticated manifest is the last file published. A dump alone is never accepted.
    await writeFile(manifestFile, inputs.box.encrypt(JSON.stringify(manifest), MANIFEST_BINDING), { flag: 'wx', mode: 0o600 });
    return report(manifest);
  } catch (error) {
    if (created) {
      await rm(dump, { force: true });
      await rm(manifestFile, { force: true });
      await rmdir(inputs.directory);
    }
    throw error;
  }
}

async function withArchive<T>(inputs: RecoveryInputs, check: (manifest: Manifest, archive: FileHandle) => Promise<T>): Promise<T> {
  const encrypted = await readFile(join(inputs.directory, 'manifest.enc'));
  let manifest: Manifest;
  try {
    manifest = JSON.parse(inputs.box.decrypt(encrypted, MANIFEST_BINDING));
  } catch {
    throw new ConflictError('Cannot authenticate the backup manifest. Check the settings key and manifest.');
  }
  if (manifest.format !== 1) throw new ConflictError('Unsupported recovery manifest version.');
  const archive = await open(join(inputs.directory, 'database.dump'), 'r');
  try {
    if (await checksum(archive) !== manifest.sha256) throw new ConflictError('The database dump checksum differs from the backup.');
    return await check(manifest, archive);
  } finally {
    await archive.close();
  }
}

/** Never assemble the server or start a worker, even when the restored queue contains approved actions. */
export async function rehearseRecovery(inputs: RecoveryInputs) {
  const start = performance.now();
  const result = await withArchive(inputs, (manifest, archive) => withRecoveryDatabase(({ databaseUrl }) =>
    offline(databaseUrl, async db => {
      compare(await inspect(db, inputs), manifest, 'original');
      const migrations = await db.migrate();
      compare(await inspect(db, inputs), manifest, 'upgraded');
      return { ...report(manifest), migrations };
    }), archive));
  return { ...result, elapsedMs: Math.round(performance.now() - start) };
}

/** Read-only check of the actual restored installation after its operator has applied migrations. */
export async function verifyRecovery(inputs: RecoveryInputs, url: string) {
  return withArchive(inputs, manifest => offline(url, async db => {
    compare(await inspect(db, inputs), manifest, 'upgraded');
    return report(manifest);
  }));
}
