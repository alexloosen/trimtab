import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** The newest modification time among the files under `dir`, or 0 if there are none. */
async function newestIn(dir: string): Promise<number> {
  let newest = 0;
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    newest = Math.max(newest, (await stat(join(entry.parentPath, entry.name))).mtimeMs);
  }
  return newest;
}

/**
 * What the log should say if the console the server serves is missing or older than its sources,
 * which happens in a checkout after `git pull` without `npm run build`: people would see the old
 * console against the new server. Null if all is well, or if there are no sources to compare with
 * (a console built elsewhere and installed on its own).
 */
export async function consoleBuildWarning(consoleDir: string): Promise<string | null> {
  const sources = join(dirname(consoleDir), 'src');
  const built = join(consoleDir, 'index.html');
  if (!existsSync(built)) return existsSync(sources) ? `The console is not built, so ${consoleDir} serves nothing: run npm run build` : null;
  if (!existsSync(sources)) return null;
  if ((await newestIn(sources)) <= (await stat(built)).mtimeMs) return null;
  return 'The console was built before its sources last changed, so people see an old version: run npm run build, then restart';
}
