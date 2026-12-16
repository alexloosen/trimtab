import { spawnSync } from 'node:child_process';
import { join, relative } from 'node:path';

interface Service {
  inspect(): { state: string; account: string; locked: boolean; disabled: boolean };
  stop(): number;
  start(): number;
  waitFor(state: 'Stopped' | 'Running'): void;
}

function checkResult(code: number, operation: 'start' | 'stop', account: string) {
  if (!code) return;
  if (code === 5) throw new Error('Access denied. Run restart-trimtab.bat as Administrator.');
  if (code === 1069) {
    throw new Error('Windows error 1069. Service logon failed for ' + account +
      '. Check Event Viewer > Windows Logs > System for Service Control Manager event 7038 or 7041. ' +
      'If the password changed, update it in services.msc > trimtab > Properties > Log On before retrying.');
  }
  throw new Error('Windows could not ' + operation + ' the trimtab service (error ' + code + '). Check the System event log.');
}

export function restartService(service: Service, checkOnly: boolean) {
  const { state, account, locked, disabled } = service.inspect();
  console.log('Trimtab service: ' + state + ' (account ' + account + ')');
  // An existing service process can still be healthy when its next logon would fail.
  if (locked) throw new Error('The service account ' + account + ' is locked out. Wait for Windows to unlock it or contact your administrator. Do not retry while locked.');
  if (disabled) throw new Error('The service account ' + account + ' is disabled. Check the service Log On settings.');
  if (state !== 'Running' && state !== 'Stopped') throw new Error('Service is ' + state + '. Check its status in services.msc before restarting.');
  if (checkOnly) return;
  if (state === 'Running') {
    console.log('[3/4] Stopping Trimtab Windows service...');
    checkResult(service.stop(), 'stop', account);
    service.waitFor('Stopped');
  } else console.log('[3/4] Trimtab Windows service is already stopped.');
  console.log('[4/4] Starting Trimtab Windows service...');
  checkResult(service.start(), 'start', account);
  service.waitFor('Running');
}

const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');

function powershell(command: string) {
  const result = spawnSync(join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference = 'Stop'; " + command],
    { encoding: 'utf8', windowsHide: true, timeout: 40_000 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || 'Windows could not confirm the service status.');
  return result.stdout.trim();
}

// sc.exe preserves the native Windows error number even on non-English installations.
function control(operation: 'stop' | 'start') {
  const result = spawnSync(join(system, 'sc.exe'), [operation, 'trimtab'], { windowsHide: true, timeout: 45_000 });
  if (result.error) throw result.error;
  if (result.status === null) throw new Error('Service control was interrupted. Check services.msc.');
  return result.status;
}

const windows: Service = {
  inspect() {
    const result = powershell(String.raw`
      $service = Get-CimInstance Win32_Service -Filter "Name='trimtab'"
      if (!$service) { throw 'The trimtab service is not installed.' }
      $name = $service.StartName -split '\\', 2
      $user = $null
      if ($name.Count -eq 2 -and $name[0] -in '.', $env:COMPUTERNAME) {
        $user = Get-CimInstance Win32_UserAccount -Filter 'LocalAccount=True' | Where-Object Name -eq $name[1]
        if (!$user) { throw 'Local service account not found. Check the trimtab Log On settings.' }
      }
      @{ state=$service.State; account=$service.StartName; locked=[bool]$user.Lockout; disabled=[bool]$user.Disabled } | ConvertTo-Json -Compress
    `);
    return JSON.parse(result) as ReturnType<Service['inspect']>;
  },
  stop: () => control('stop'),
  start: () => control('start'),
  waitFor(state) {
    powershell("(Get-Service -Name trimtab).WaitForStatus('" + state + "', [TimeSpan]::FromSeconds(30))");
  },
};

if (process.argv[1] && relative(process.argv[1], import.meta.filename) === '') {
  try {
    restartService(windows, process.argv[2] !== '--restart');
  } catch (error) {
    console.error('[ERROR] ' + (error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  }
}
