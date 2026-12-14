import { execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { request, type IncomingHttpHeaders } from 'node:http';
import { createServer } from 'node:https';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';

export const lanPort = 8443;

export interface Adapter {
  name: string;
  address: string;
  netmask: string;
}

export function privateAddress(address: string) {
  return isIPv4(address) && /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(address);
}

export function adapters(): Adapter[] {
  return Object.entries(networkInterfaces()).flatMap(([name, interfaces]) =>
    (interfaces ?? []).filter(entry => !entry.internal && privateAddress(entry.address) &&
      !/^(vEthernet|docker|VMware|VirtualBox|Tailscale|WSL)/i.test(name))
      .map(({ address, netmask }) => ({ name, address, netmask })));
}

export function sameNetwork(adapter: Adapter, remote: string) {
  if (!isIPv4(remote) || !isIPv4(adapter.address) || !isIPv4(adapter.netmask) || adapter.netmask === '0.0.0.0') return false;
  if (adapter.address === '127.0.0.1') return remote === adapter.address;
  if (!privateAddress(adapter.address) || !privateAddress(remote)) return false;
  const left = adapter.address.split('.');
  const right = remote.split('.');
  return adapter.netmask.split('.').every((mask, i) => (Number(left[i]) & Number(mask)) === (Number(right[i]) & Number(mask)));
}

// Windows protects the key for the server account. Only the public leaf fingerprint goes to the desktop.
const certificateScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
$path = $env:TRIMTAB_LAN_KEY
if ([IO.File]::Exists($path)) {
  $pfx = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($path), $null, $scope)
  $cert = [Security.Cryptography.X509Certificates.X509Certificate2]::new(
    $pfx, [string]::Empty, [Security.Cryptography.X509Certificates.X509KeyStorageFlags]::EphemeralKeySet)
} else {
  $rsa = [Security.Cryptography.RSA]::Create(2048)
  $req = [Security.Cryptography.X509Certificates.CertificateRequest]::new(
    'CN=Trimtab LAN ' + $env:TRIMTAB_LAN_IP, $rsa, [Security.Cryptography.HashAlgorithmName]::SHA256,
    [Security.Cryptography.RSASignaturePadding]::Pkcs1)
  $names = [Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
  $names.AddIpAddress([Net.IPAddress]::Parse($env:TRIMTAB_LAN_IP))
  $req.CertificateExtensions.Add($names.Build())
  $req.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($false,$false,0,$true))
  $req.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new(
    [Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature, $true))
  $oids = [Security.Cryptography.OidCollection]::new()
  [void]$oids.Add([Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.1'))
  $req.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($oids,$false))
  $cert = $req.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-5), [DateTimeOffset]::UtcNow.AddDays(365))
  $pfx = $cert.Export([Security.Cryptography.X509Certificates.X509ContentType]::Pfx)
  $sealed = [Security.Cryptography.ProtectedData]::Protect($pfx,$null,$scope)
  $file = [IO.File]::Open($path,[IO.FileMode]::CreateNew)
  try { $file.Write($sealed,0,$sealed.Length) } finally { $file.Dispose() }
}
[Convert]::ToBase64String($cert.RawData)
[Convert]::ToBase64String($pfx)
`;

export function lanCertificate(address: string, keyPath: string) {
  if (!privateAddress(address) && address !== '127.0.0.1') throw new Error('Expected a local network address.');
  let material: string;
  try {
    material = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', certificateScript], {
      env: { ...process.env, TRIMTAB_LAN_IP: address, TRIMTAB_LAN_KEY: keyPath },
      encoding: 'utf8', windowsHide: true, timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    throw new Error('Could not open the LAN certificate. Use the original Windows account and check the key file and Windows PowerShell.');
  }
  const [der, pfx] = material.trim().split(/\s+/);
  if (!der || !pfx) throw new Error('Windows could not create the LAN certificate.');
  const cert = new X509Certificate(Buffer.from(der, 'base64'));
  if (!cert.checkIP(address) || cert.ca || !cert.verify(cert.publicKey) || Date.parse(cert.validTo) <= Date.now()) {
    throw new Error('The saved LAN certificate has expired or changed. See Renew desktop pairing in Read me.md.');
  }
  const code = createHash('sha256').update(cert.raw).digest('hex').slice(0, 32).toUpperCase();
  return { cert, code, pfx: Buffer.from(pfx, 'base64') };
}

function endToEnd(headers: IncomingHttpHeaders) {
  const clean = { ...headers };
  const names = (headers.connection ?? '').split(',').map(name => name.trim().toLowerCase());
  for (const name of [...names, 'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te',
    'trailer', 'transfer-encoding', 'upgrade', 'forwarded', 'x-trimtab-identity', 'x-real-ip']) delete clean[name];
  for (const name of Object.keys(clean)) if (name.startsWith('x-forwarded-')) delete clean[name];
  return clean;
}

/** One HTTPS endpoint for the local Trimtab server. Clients cannot select the upstream. */
export function lanServer(adapter: Adapter, pfx: Buffer, serverPort: number) {
  return createServer({ pfx, minVersion: 'TLSv1.2' }, (req, res) => {
    const remote = req.socket.remoteAddress ?? '';
    const authority = adapter.address + ':' + req.socket.localPort;
    if (!sameNetwork(adapter, remote) || req.headers.host !== authority ||
        !req.url?.startsWith('/') || req.url.startsWith('//') || req.headers.upgrade) {
      res.writeHead(403).end();
      return;
    }
    const headers = endToEnd(req.headers);
    headers.host = authority;
    const upstream = request({ host: '127.0.0.1', port: serverPort, method: req.method, path: req.url, headers }, reply => {
      const result = endToEnd(reply.headers);
      if (result['set-cookie']) {
        result['set-cookie'] = result['set-cookie'].map(cookie => /;\s*secure(?:;|$)/i.test(cookie) ? cookie : cookie + '; Secure');
      }
      res.writeHead(reply.statusCode ?? 502, result);
      reply.on('error', () => res.destroy());
      reply.pipe(res);
    });
    res.on('close', () => upstream.destroy());
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502).end('Trimtab is unavailable. Check the server window.');
      else res.destroy();
    });
    req.pipe(upstream);
  });
}

export async function assertRunning(serverPort: number) {
  const local = 'http://127.0.0.1:' + serverPort;
  let state: unknown;
  try {
    const response = await fetch(local + '/api/auth/first-admin', { redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (response.ok) state = await response.json();
  } catch {
    throw new Error('Start Trimtab on this server first. Check ' + local + ' before sharing.');
  }
  if (!state || typeof state !== 'object' || !('needed' in state) || typeof state.needed !== 'boolean') {
    throw new Error('Could not verify the local Trimtab server at ' + local + '.');
  }
  if ('gateway' in state && state.gateway) throw new Error('This installation requires the company identity gateway. Use its HTTPS address.');
  if (state.needed) throw new Error('Create the first administrator on this server at ' + local + ' before sharing.');
}
