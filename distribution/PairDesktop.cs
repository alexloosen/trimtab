// Standalone Windows client. It needs only the .NET Framework included with Windows.
// No password, setup code or private key is exchanged here.
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.RegularExpressions;

internal static class PairDesktop
{
    private static IPAddress Address(string input, bool checkOnly)
    {
        IPAddress ip;
        if (!IPAddress.TryParse(input, out ip) || ip.ToString() != input || ip.AddressFamily != AddressFamily.InterNetwork)
            throw new Exception("Copy the full pairing line from the server.");
        byte[] bytes = ip.GetAddressBytes();
        if (bytes[0] == 10 || (bytes[0] == 192 && bytes[1] == 168) ||
            (bytes[0] == 172 && bytes[1] >= 16 && bytes[1] <= 31) || (checkOnly && ip.Equals(IPAddress.Loopback)))
            return ip;
        throw new Exception("Use the private IPv4 address shown on the Trimtab server.");
    }

    private static bool Matches(X509Certificate2 cert, IPAddress ip, string fingerprint)
    {
        using (var sha = SHA256.Create())
        {
            string digest = BitConverter.ToString(sha.ComputeHash(cert.RawData)).Replace("-", "");
            if (!digest.StartsWith(fingerprint, StringComparison.OrdinalIgnoreCase)) return false;
        }
        // Accept exactly one IPv4 SAN. No other hostnames, wildcard or issuing authority.
        var san = cert.Extensions["2.5.29.17"];
        var constraints = cert.Extensions["2.5.29.19"] as X509BasicConstraintsExtension;
        var eku = cert.Extensions["2.5.29.37"] as X509EnhancedKeyUsageExtension;
        return san != null && BitConverter.ToString(san.RawData) == "30-06-87-04-" + BitConverter.ToString(ip.GetAddressBytes()) &&
            constraints != null && !constraints.CertificateAuthority &&
            eku != null && eku.EnhancedKeyUsages.Count == 1 && eku.EnhancedKeyUsages[0].Value == "1.3.6.1.5.5.7.3.1" &&
            cert.Subject == "CN=Trimtab LAN " + ip && cert.Issuer == cert.Subject &&
            cert.NotBefore <= DateTime.Now && DateTime.Now < cert.NotAfter;
    }

    private static X509Certificate2 Verify(IPAddress ip, int port, string fingerprint)
    {
        using (var tcp = new TcpClient())
        {
            tcp.ReceiveTimeout = tcp.SendTimeout = 7000;
            try
            {
                if (!tcp.ConnectAsync(ip, port).Wait(7000)) throw new TimeoutException();
            }
            catch (Exception)
            {
                throw new Exception("Cannot reach the server. Check that Share Trimtab is still running, both PCs use the same network and its private firewall rule is allowed.");
            }
            // This handshake authenticates the leaf against the server's out-of-band code.
            // Never install a root or change the process-wide TLS validation callback.
            using (var tls = new SslStream(tcp.GetStream(), false, delegate(object sender, X509Certificate peer,
                X509Chain chain, SslPolicyErrors errors)
            {
                if (peer == null) return false;
                using (var cert = new X509Certificate2(peer)) return Matches(cert, ip, fingerprint);
            }))
            {
                try { tls.AuthenticateAsClient(ip.ToString(), null, SslProtocols.Tls12, false); }
                catch (Exception)
                {
                    throw new Exception("Could not verify the server certificate. Check the pairing code and clocks on both PCs. No trust was added.");
                }
                return new X509Certificate2(tls.RemoteCertificate);
            }
        }
    }

    private static void TrustLeaf(X509Certificate2 cert)
    {
        // Keep the verified bytes locked until the Windows certificate utility exits.
        string path = Path.Combine(Path.GetTempPath(), "trimtab-" + Guid.NewGuid().ToString("N") + ".cer");
        var bytes = cert.RawData;
        using (var file = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            file.Write(bytes, 0, bytes.Length);
        try
        {
            using (var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                if (!File.ReadAllBytes(path).SequenceEqual(bytes)) throw new Exception("The verified certificate changed. Please retry.");
                var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "certutil.exe"),
                    "-addstore TrustedPeople \"" + path + "\"");
                start.UseShellExecute = true;
                start.Verb = "runas";
                start.WindowStyle = ProcessWindowStyle.Hidden;
                using (var process = Process.Start(start))
                {
                    process.WaitForExit();
                    if (process.ExitCode != 0) throw new Exception("Windows could not trust this server. Check your organization's certificate policy.");
                }
            }
        }
        finally { File.Delete(path); }
    }

    private static int Main(string[] args)
    {
        bool checkOnly = args.Length == 2 && args[0] == "--check";
        try
        {
            int port = checkOnly ? int.Parse(args[1]) : 8443;
            if (args.Length != 0 && !checkOnly) throw new Exception("Open Pair Trimtab without arguments.");
            Console.WriteLine("Trimtab   |   Connect this desktop");
            Console.WriteLine("Paste the pairing line shown by Share Trimtab on the server.");
            Console.WriteLine("Use a trusted copy. Never enter a password or admin setup code here.");
            Console.Write("> ");
            string[] parts = Regex.Split((Console.ReadLine() ?? "").Trim(), @"\s+");
            if (parts.Length != 2 || !Regex.IsMatch(parts[1], "^[A-Fa-f0-9]{32}$"))
                throw new Exception("The line should contain an IP address and 32 characters. Copy it again.");
            var ip = Address(parts[0], checkOnly);
            using (var cert = Verify(ip, port, parts[1]))
            {
                string link = "https://" + ip + ":" + port;
                Console.WriteLine("Verified " + link + " until " + cert.NotAfter.ToString("yyyy-MM-dd") + ".");
                if (checkOnly) return 0;
                Console.WriteLine("This will trust this server certificate for all users on this PC in Windows Trusted People.");
                Console.WriteLine("Only continue on your own PC or with approval from your administrator.");
                Console.Write("Type PAIR to continue, or press Enter to cancel. ");
                if (Console.ReadLine() != "PAIR") return 0;
                TrustLeaf(cert);
                Console.WriteLine("Paired. Open " + link + " in Chrome and bookmark it. Stop if you see a certificate warning.");
                Console.WriteLine("To unpair, remove the certificate with thumbprint " + cert.Thumbprint + " from Trusted People in certlm.msc.");
                Process.Start(new ProcessStartInfo(link) { UseShellExecute = true });
            }
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
        finally
        {
            if (!checkOnly && !Console.IsInputRedirected)
            {
                Console.WriteLine("Press Enter to close.");
                Console.ReadLine();
            }
        }
    }
}
