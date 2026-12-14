import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline/promises';
import { adapters, assertRunning, lanCertificate, lanPort, lanServer, type Adapter } from './lan.ts';

const serverPort = 4100;

async function prompt(question: string) {
  const form = createInterface({ input: stdin, output: stdout });
  try {
    return (await form.question(question + '\n> ')).trim();
  } finally {
    form.close();
  }
}

async function selectAdapter(): Promise<Adapter> {
  const choices = adapters();
  const first = choices[0];
  if (!first) throw new Error('Connect this server to the same private Ethernet or Wi-Fi network as your desktop first.');
  if (choices.length === 1) return first;
  choices.forEach(({ name, address }, i) => console.log((i + 1) + '. ' + name + '  ' + address));
  const choice = choices[Number(await prompt('Enter the number of the network shared with the desktop.')) - 1];
  if (!choice) throw new Error('No network selected. Sharing is off.');
  return choice;
}

function windows(command: string, address: string) {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop'\n" + command], {
    windowsHide: true, timeout: 90_000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, TRIMTAB_LAN_IP: address, TRIMTAB_LAN_PORT: String(lanPort), TRIMTAB_NODE: process.execPath },
  }).trim();
}

function checkProfile(adapter: Adapter) {
  let profile: string;
  try {
    profile = windows(`
      $nic = Get-NetIPAddress -IPAddress $env:TRIMTAB_LAN_IP -AddressFamily IPv4
      (Get-NetConnectionProfile -InterfaceIndex $nic.InterfaceIndex).NetworkCategory.ToString()
    `, adapter.address);
  } catch {
    throw new Error('Cannot check the Windows network profile. Check Network & internet settings for ' + adapter.name + '.');
  }
  if (profile !== 'Private' && profile !== 'DomainAuthenticated') {
    throw new Error('Windows marks ' + adapter.name + ' as ' + (profile || 'unknown') + '. Sharing is off.\n' +
      'Only on a trusted LAN, open Settings > Network & internet > Ethernet or Wi-Fi > network properties, select Private and retry.');
  }
}

// Ask Windows to elevate only the fixed firewall change. The server itself stays unprivileged.
async function firewall(adapter: Adapter) {
  const name = 'Trimtab-LAN-' + adapter.address;
  const found = windows(`
    if (Get-NetFirewallRule -DisplayName ('Trimtab-LAN-' + $env:TRIMTAB_LAN_IP) -ErrorAction SilentlyContinue) { 'present' }
  `, adapter.address);
  if (found === 'present') return;
  console.log('Windows can allow this Node executable on ' + adapter.address + ':' + lanPort +
    ' from the local subnet on Private and Domain networks. The rule stays until removed.');
  const choice = (await prompt('Type ALLOW for the Windows administrator prompt or SKIP if IT already provides access. Enter cancels.')).toUpperCase();
  if (choice === 'SKIP') return;
  if (choice !== 'ALLOW') throw new Error('Sharing cancelled. No firewall rule requested.');
  try {
    const exit = windows(String.raw`
      $rule = 'name=Trimtab-LAN-' + $env:TRIMTAB_LAN_IP
      $program = 'program="' + $env:TRIMTAB_NODE + '"'
      $argsForRule = @('advfirewall','firewall','add','rule',$rule,'dir=in','action=allow','protocol=TCP',
        ('localport=' + $env:TRIMTAB_LAN_PORT),('localip=' + $env:TRIMTAB_LAN_IP),
        'remoteip=localsubnet','profile=private,domain',$program)
      (Start-Process -FilePath "$env:SystemRoot\System32\netsh.exe" -ArgumentList $argsForRule -WindowStyle Hidden -Verb RunAs -Wait -PassThru).ExitCode
    `, adapter.address);
    if (exit !== '0') throw new Error('Firewall request failed');
    console.log('Windows Firewall rule added. To remove it later, delete inbound rule ' + name + '.');
  } catch {
    throw new Error('Windows did not confirm the firewall rule. Check with your administrator. Sharing is off.');
  }
}

async function share() {
  const checkOnly = process.argv[2] === '--check';
  if (process.argv.length > (checkOnly ? 3 : 2)) throw new Error('Usage: node share.ts [--check]');
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) throw new Error('Use Share Trimtab on the Windows server.');
  await assertRunning(serverPort);
  const adapter = await selectAdapter();
  const { address, name } = adapter;
  console.log('Selected ' + name + '  ' + address);
  checkProfile(adapter);
  if (checkOnly) {
    console.log('The local server and Windows network profile are ready. No settings changed.');
    return;
  }
  console.log('Other devices on this subnet will be able to reach the Trimtab sign-in page over HTTPS.');
  if ((await prompt('Type SHARE to continue, or press Enter to cancel.')).toUpperCase() !== 'SHARE') {
    console.log('Sharing is off.');
    return;
  }
  const folder = join(process.env.LOCALAPPDATA, 'Trimtab', 'LAN');
  mkdirSync(folder, { recursive: true });
  const { cert, code, pfx } = lanCertificate(address, join(folder, address + '.bin'));
  await firewall(adapter);
  checkProfile(adapter);
  const server = lanServer(adapter, pfx, serverPort);
  try {
    server.listen(lanPort, address);
    await once(server, 'listening');
  } catch {
    throw new Error('Cannot open ' + address + ':' + lanPort + '. Check whether another Share Trimtab window is already running.');
  }
  console.log('\nOn the Windows desktop, run Pair Trimtab.exe once. Paste this line from the server.\n');
  console.log('  ' + address + ' ' + code);
  console.log('\nAfter pairing, open https://' + address + ':' + lanPort + ' in Chrome. Sign in with your own Trimtab account.');
  console.log('The certificate expires on ' + cert.validTo + '. Keep this window open. Ctrl+C stops sharing.');
  console.log('Repeat Share Trimtab after a server restart. Use the same Windows account to keep the pairing.');
  process.on('SIGINT', () => { server.close(); server.closeAllConnections(); });
}

try {
  await share();
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Sharing did not start. See Read me.md.');
  process.exitCode = 1;
}
