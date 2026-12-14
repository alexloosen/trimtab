import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

/** Ship a standalone desktop tool. No Node runtime, script policy change or admin code runs on launch. */
export function buildPairingTool(folder: string) {
  const compiler = join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const output = join(folder, 'Pair Trimtab.exe');
  execFileSync(compiler, ['/nologo', '/target:exe', '/optimize+', '/warnaserror+', '/out:' + output,
    join(import.meta.dirname, 'PairDesktop.cs')], { windowsHide: true, stdio: 'inherit' });
  return output;
}
