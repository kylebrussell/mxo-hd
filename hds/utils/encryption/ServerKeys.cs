using System;
using System.Collections.Generic;
using System.IO;
using System.Numerics;
using System.Security.Cryptography;
using System.Text;
using hds.accounts;
using hds.shared;

namespace hds
{
    /// <summary>A bad or missing RSA key configuration. The server refuses to start on one.</summary>
    public sealed class ServerKeyConfigurationException : Exception
    {
        public ServerKeyConfigurationException(string message) : base(message) { }
        public ServerKeyConfigurationException(string message, Exception inner) : base(message, inner) { }
    }

    /// <summary>
    /// The two RSA keys the native login protocol needs (docs/SERVER-KEYS.md):
    ///  - the auth server key (1024-bit, e = 17): launchers encrypt the login blob to it, and it signs margin tickets;
    ///  - the root key (2048-bit, e = 17): it signs the server key, and its modulus is what a patched launcher.exe trusts.
    /// </summary>
    public sealed class ServerKeySet
    {
        internal ServerKeySet(RSAParameters serverPrivate, RSAParameters rootPrivate, bool serverIsFixture, bool rootIsFixture,
            string source, IReadOnlyList<string> warnings)
        {
            ServerPrivate = serverPrivate;
            RootPrivate = rootPrivate;
            ServerPublic = new RSAParameters { Modulus = serverPrivate.Modulus, Exponent = serverPrivate.Exponent };
            RootPublic = new RSAParameters { Modulus = rootPrivate.Modulus, Exponent = rootPrivate.Exponent };
            ServerIsDevFixture = serverIsFixture;
            RootIsDevFixture = rootIsFixture;
            Source = source;
            Warnings = warnings ?? Array.Empty<string>();
            PublicKeyId = serverIsFixture ? ServerKeyLoader.DevFixturePublicKeyId : ServerKeyLoader.DerivePublicKeyId(ServerPublic);
        }

        public RSAParameters ServerPrivate { get; }
        public RSAParameters ServerPublic { get; }
        public RSAParameters RootPrivate { get; }
        public RSAParameters RootPublic { get; }

        /// <summary>The server key is the one committed in MxoRSA.cs (public knowledge).</summary>
        public bool ServerIsDevFixture { get; }

        /// <summary>The root key is the one committed in MxoRSA.cs (public knowledge).</summary>
        public bool RootIsDevFixture { get; }

        /// <summary>Either key is a committed fixture: fine for local dev and QA, never for a reachable server.</summary>
        public bool UsesDevFixture => ServerIsDevFixture || RootIsDevFixture;

        /// <summary>Where the keys came from, for the startup line. Never includes key material.</summary>
        public string Source { get; }

        public IReadOnlyList<string> Warnings { get; }

        /// <summary>
        /// The id sent in AS_GetPublicKeyReply and expected back in AS_AuthRequest. launcher.exe caches the server key in
        /// pubkey.dat under this id and skips its check when the id matches, so a deployment key gets an id derived from
        /// the key itself: a rotated key gets a new id and the launcher re-verifies it instead of reusing a stale cache.
        /// The dev fixture keeps 4, the id every existing client and tool already uses.
        /// </summary>
        public uint PublicKeyId { get; }

        /// <summary>Short SHA-256 fingerprint of the root modulus, to match a patched launcher to a deployment.</summary>
        public string RootFingerprint => ServerKeyLoader.Fingerprint(RootPublic.Modulus);

        public string ServerFingerprint => ServerKeyLoader.Fingerprint(ServerPublic.Modulus);
    }

    /// <summary>
    /// Loads the server and root RSA keys for this deployment. Precedence:
    ///  1. MXO_AUTH_RSA_KEY_FILE and MXO_ROOT_RSA_KEY_FILE (both, or neither);
    ///  2. MXO_RSA_KEY_DIR, holding auth-server.key.xml and root.key.xml (as written by <c>hds --generate-keys</c>);
    ///  3. otherwise the dev/test fixture keys committed in MxoRSA.cs, but only when MXO_ENV isn't production.
    /// With MXO_ENV=production, a missing configuration or a configured file that holds a fixture key refuses startup.
    /// Files may be .NET RSAKeyValue XML or PEM (PKCS#1 or PKCS#8).
    /// </summary>
    public static class ServerKeyLoader
    {
        public const string KeyDirVariable = "MXO_RSA_KEY_DIR";
        public const string ServerKeyFileVariable = "MXO_AUTH_RSA_KEY_FILE";
        public const string RootKeyFileVariable = "MXO_ROOT_RSA_KEY_FILE";

        public const string ServerKeyFileName = "auth-server.key.xml";
        public const string RootKeyFileName = "root.key.xml";
        public const string ServerPublicFileName = "auth-server.pub.xml";
        public const string RootPublicFileName = "root.pub.xml";

        /// <summary>launcher.exe takes a 128-byte server modulus and hardcodes e = 17 for the root (docs/CLIENT-SETUP-PLAN.md).</summary>
        public const int ServerModulusBits = 1024;
        public const int RootModulusBits = 2048;
        public const int PublicExponent = 17;

        public const uint DevFixturePublicKeyId = 4;

        private static readonly Lazy<RSAParameters> FixtureServer =
            new Lazy<RSAParameters>(() => ParseKey(MxoRSA.DevFixtureServerKeyXml, "dev fixture server key"));
        private static readonly Lazy<RSAParameters> FixtureRoot =
            new Lazy<RSAParameters>(() => ParseKey(MxoRSA.DevFixtureRootKeyXml, "dev fixture root key"));

        public static ServerKeySet LoadFromEnvironment() =>
            Load(Environment.GetEnvironmentVariable, DeploymentEnvironment.IsProduction);

        public static ServerKeySet Load(Func<string, string> environment, bool production)
        {
            string serverFile = Blank(environment(ServerKeyFileVariable));
            string rootFile = Blank(environment(RootKeyFileVariable));
            string keyDir = Blank(environment(KeyDirVariable));

            if ((serverFile == null) != (rootFile == null))
                throw new ServerKeyConfigurationException(
                    $"Set both {ServerKeyFileVariable} and {RootKeyFileVariable}, or neither (the root key signs the server key).");

            string source;
            if (serverFile != null)
            {
                source = $"{ServerKeyFileVariable}/{RootKeyFileVariable}";
            }
            else if (keyDir != null)
            {
                serverFile = Path.Combine(keyDir, ServerKeyFileName);
                rootFile = Path.Combine(keyDir, RootKeyFileName);
                source = $"{KeyDirVariable}={keyDir}";
            }
            else
            {
                if (production)
                    throw new ServerKeyConfigurationException(
                        $"{DeploymentEnvironment.Variable}=production needs this deployment's own RSA keys, but none are configured. " +
                        $"Run `hds --generate-keys <dir>` (outside the repository) and set {KeyDirVariable}=<dir>. See docs/SERVER-KEYS.md.");
                return DevFixture();
            }

            var warnings = new List<string>();
            RSAParameters server = ReadKeyFile(serverFile, "auth server key", warnings);
            RSAParameters root = ReadKeyFile(rootFile, "root key", warnings);
            return Build(server, root, production, source, warnings);
        }

        /// <summary>The committed keys. Anyone with the repository holds their private halves: dev and tests only.</summary>
        public static ServerKeySet DevFixture() =>
            new ServerKeySet(FixtureServer.Value, FixtureRoot.Value, true, true, "committed DEV fixture keys (MxoRSA.cs)", null);

        /// <summary>Validates a key pair and checks it against the fixtures. Throws on anything the protocol can't use.</summary>
        public static ServerKeySet Build(RSAParameters server, RSAParameters root, bool production, string source, List<string> warnings = null)
        {
            Validate(server, ServerModulusBits, "auth server key");
            Validate(root, RootModulusBits, "root key");
            bool serverFixture = SameModulus(server, FixtureServer.Value);
            bool rootFixture = SameModulus(root, FixtureRoot.Value);
            if (production && (serverFixture || rootFixture))
                throw new ServerKeyConfigurationException(
                    $"{DeploymentEnvironment.Variable}=production refuses the committed dev fixture " +
                    (serverFixture && rootFixture ? "keys" : serverFixture ? "auth server key" : "root key") +
                    $" ({source}): the private halves are public in the repository. Generate this deployment's own with `hds --generate-keys <dir>`.");
            return new ServerKeySet(server, root, serverFixture, rootFixture, source, warnings);
        }

        /// <summary>
        /// <c>hds --generate-keys &lt;dir&gt; [--force | --server-only]</c>: writes a fresh server and root key pair for one
        /// deployment, plus their public halves (root.pub.xml is what scripts/patch-client-launcher.py --root-key takes).
        /// Never prints private key material. Refuses to overwrite existing keys without --force, because a new root key
        /// means re-patching every launcher. --server-only rotates just the auth server key, signed by the root key
        /// already in the directory, so patched launchers keep working (they re-verify the new key under its new id).
        /// </summary>
        public static ServerKeySet Generate(string directory, bool force, TextWriter log, bool serverOnly = false)
        {
            if (string.IsNullOrWhiteSpace(directory))
                throw new ServerKeyConfigurationException("Usage: hds --generate-keys <dir> [--force | --server-only]");
            Directory.CreateDirectory(directory);
            string serverPath = Path.Combine(directory, ServerKeyFileName);
            string rootPath = Path.Combine(directory, RootKeyFileName);
            RSAParameters root;
            if (serverOnly)
            {
                if (!File.Exists(rootPath))
                    throw new ServerKeyConfigurationException($"--server-only needs the existing root key at {rootPath}.");
                root = ReadKeyFile(rootPath, "root key", new List<string>());
            }
            else
            {
                if (!force)
                {
                    foreach (string path in new[] { serverPath, rootPath })
                    {
                        if (File.Exists(path))
                            throw new ServerKeyConfigurationException($"{path} already exists; pass --server-only to rotate just the server key, " +
                                                                      "or --force to replace both (a new root key means re-patching every launcher).");
                    }
                }
                root = RsaKeyGenerator.Generate(RootModulusBits, PublicExponent);
            }

            RSAParameters server = RsaKeyGenerator.Generate(ServerModulusBits, PublicExponent);
            ServerKeySet keys = Build(server, root, production: false, source: $"generated in {directory}");

            WriteKeyFile(serverPath, ToXml(server, includePrivate: true), secret: true);
            WriteKeyFile(Path.Combine(directory, ServerPublicFileName), ToXml(server, includePrivate: false), secret: false);
            if (!serverOnly)
            {
                WriteKeyFile(rootPath, ToXml(root, includePrivate: true), secret: true);
                WriteKeyFile(Path.Combine(directory, RootPublicFileName), ToXml(root, includePrivate: false), secret: false);
            }

            string full = Path.GetFullPath(directory);
            log?.WriteLine(serverOnly
                ? $"Rotated the auth server key in {full} ({ServerKeyFileName} private, {ServerPublicFileName} public); the root key is unchanged."
                : $"Wrote {ServerKeyFileName}, {RootKeyFileName} (private, keep secret) and {ServerPublicFileName}, {RootPublicFileName} (public) to {full}");
            log?.WriteLine($"  auth server key: {ServerModulusBits}-bit e={PublicExponent}, fingerprint {keys.ServerFingerprint}, key id 0x{keys.PublicKeyId:x8}");
            log?.WriteLine($"  root key:        {RootModulusBits}-bit e={PublicExponent}, fingerprint {keys.RootFingerprint}");
            log?.WriteLine($"Start hds with {KeyDirVariable}={full} (restart it to pick up a rotated key).");
            if (!serverOnly)
                log?.WriteLine($"For the stock client: python3 scripts/patch-client-launcher.py <launcher.exe> --root-key {Path.Combine(full, RootPublicFileName)}");
            return keys;
        }

        internal static RSAParameters ParseKey(string text, string what)
        {
            try
            {
                using RSA rsa = RSA.Create();
                if (text.Contains("-----BEGIN", StringComparison.Ordinal))
                    rsa.ImportFromPem(text);
                else
                    rsa.FromXmlString(text);
                try
                {
                    return rsa.ExportParameters(true);
                }
                catch (CryptographicException e)
                {
                    throw new ServerKeyConfigurationException(
                        $"The {what} is a public key only; hds needs the private key file (*.key.xml), not a *.pub.xml.", e);
                }
            }
            catch (Exception e) when (e is CryptographicException || e is ArgumentException || e is FormatException || e is System.Xml.XmlException)
            {
                throw new ServerKeyConfigurationException($"The {what} isn't a private RSA key in XML or PEM form ({e.GetType().Name}).", e);
            }
        }

        internal static uint DerivePublicKeyId(RSAParameters publicKey)
        {
            byte[] hash = SHA256.HashData(Concat(publicKey.Modulus, publicKey.Exponent));
            uint id = BitConverter.ToUInt32(hash, 0) & 0x7FFFFFFF;
            // Stay clear of 0 and of the fixture's 4 (and anything below it) so a deployment key is never mistaken for it.
            return id <= DevFixturePublicKeyId ? id + DevFixturePublicKeyId + 1 : id;
        }

        internal static string Fingerprint(byte[] modulus) =>
            Convert.ToHexString(SHA256.HashData(modulus), 0, 8).ToLowerInvariant();

        internal static string ToXml(RSAParameters parameters, bool includePrivate)
        {
            using RSA rsa = RSA.Create();
            rsa.ImportParameters(parameters);
            return rsa.ToXmlString(includePrivate);
        }

        private static RSAParameters ReadKeyFile(string path, string what, List<string> warnings)
        {
            string text;
            try
            {
                text = File.ReadAllText(path);
            }
            catch (Exception e) when (e is IOException || e is UnauthorizedAccessException)
            {
                throw new ServerKeyConfigurationException($"Can't read the {what} at {path} ({e.GetType().Name}).", e);
            }
            if (!OperatingSystem.IsWindows())
            {
                UnixFileMode mode = File.GetUnixFileMode(path);
                if ((mode & (UnixFileMode.GroupRead | UnixFileMode.OtherRead | UnixFileMode.GroupWrite | UnixFileMode.OtherWrite)) != 0)
                    warnings.Add($"{path} is readable by other users; chmod 600 it.");
            }
            return ParseKey(text, $"{what} at {path}");
        }

        private static void Validate(RSAParameters key, int bits, string what)
        {
            if (key.Modulus == null || key.D == null || key.P == null || key.Q == null)
                throw new ServerKeyConfigurationException($"The {what} must be a private key.");
            if (key.Modulus.Length * 8 != bits || (key.Modulus[0] & 0x80) == 0)
                throw new ServerKeyConfigurationException($"The {what} must be {bits}-bit (launcher.exe fixes the size); got {new BigInteger(key.Modulus, true, true).GetBitLength()}-bit.");
            if (new BigInteger(key.Exponent, true, true) != PublicExponent)
                throw new ServerKeyConfigurationException($"The {what} must have public exponent {PublicExponent} (the protocol carries it as one byte and the launcher hardcodes it).");
            // The pair has to actually work: a sign/verify round trip catches mismatched or corrupted private parts.
            try
            {
                using RSA rsa = RSA.Create();
                rsa.ImportParameters(key);
                byte[] probe = RandomNumberGenerator.GetBytes(32);
                byte[] signature = rsa.SignData(probe, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
                using RSA pub = RSA.Create();
                pub.ImportParameters(new RSAParameters { Modulus = key.Modulus, Exponent = key.Exponent });
                if (!pub.VerifyData(probe, signature, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1))
                    throw new ServerKeyConfigurationException($"The {what}'s private and public halves don't match.");
            }
            catch (CryptographicException e)
            {
                throw new ServerKeyConfigurationException($"The {what} doesn't import as a working RSA key ({e.Message}).", e);
            }
        }

        private static bool SameModulus(RSAParameters a, RSAParameters b) =>
            a.Modulus != null && b.Modulus != null && CryptographicOperations.FixedTimeEquals(a.Modulus, b.Modulus);

        private static void WriteKeyFile(string path, string xml, bool secret)
        {
            string temp = path + ".tmp";
            File.Delete(temp);
            if (!OperatingSystem.IsWindows())
            {
                // Create owner-only before writing any secret bytes.
                using (new FileStream(temp, new FileStreamOptions
                       {
                           Mode = FileMode.Create, Access = FileAccess.Write,
                           UnixCreateMode = secret ? UnixFileMode.UserRead | UnixFileMode.UserWrite
                                                   : UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.GroupRead | UnixFileMode.OtherRead,
                       }))
                {
                }
            }
            File.WriteAllText(temp, xml + Environment.NewLine, new UTF8Encoding(false));
            File.Move(temp, path, overwrite: true);
        }

        private static string Blank(string value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

        private static byte[] Concat(byte[] a, byte[] b)
        {
            byte[] result = new byte[a.Length + b.Length];
            Buffer.BlockCopy(a, 0, result, 0, a.Length);
            Buffer.BlockCopy(b, 0, result, a.Length, b.Length);
            return result;
        }
    }

    /// <summary>
    /// RSA key generation with a chosen public exponent. .NET's RSA.Create(bits) always uses 65537, but launcher.exe
    /// needs e = 17 for both keys, so the key is built from two random primes here (the same way AccountKeys builds the
    /// 768-bit account keys), with the CRT parameters .NET needs to import it.
    /// </summary>
    public static class RsaKeyGenerator
    {
        public static RSAParameters Generate(int bits, int exponent)
        {
            if (bits % 16 != 0 || bits < 512) throw new ArgumentOutOfRangeException(nameof(bits));
            BigInteger e = exponent;
            int half = bits / 2;
            while (true)
            {
                BigInteger p = RandomPrime(half, e);
                BigInteger q = RandomPrime(half, e);
                if (p == q) continue;
                if (p < q) (p, q) = (q, p);
                BigInteger n = p * q;
                if (n.GetBitLength() != bits) continue;
                BigInteger phi = (p - 1) * (q - 1);
                BigInteger d = ModInverse(e, phi);
                if (d.IsZero) continue;
                BigInteger qInv = ModInverse(q, p);
                if (qInv.IsZero) continue;
                int bytes = bits / 8;
                int halfBytes = bytes / 2;
                return new RSAParameters
                {
                    Modulus = Fixed(n, bytes),
                    Exponent = e.ToByteArray(isUnsigned: true, isBigEndian: true),
                    D = Fixed(d, bytes),
                    P = Fixed(p, halfBytes),
                    Q = Fixed(q, halfBytes),
                    DP = Fixed(d % (p - 1), halfBytes),
                    DQ = Fixed(d % (q - 1), halfBytes),
                    InverseQ = Fixed(qInv, halfBytes),
                };
            }
        }

        private static BigInteger RandomPrime(int bits, BigInteger e)
        {
            int bytes = bits / 8;
            while (true)
            {
                byte[] buffer = RandomNumberGenerator.GetBytes(bytes);
                buffer[0] |= 0xC0;           // top two bits set: the product has exactly 2 * bits bits
                buffer[bytes - 1] |= 0x01;   // odd
                BigInteger candidate = new BigInteger(buffer, isUnsigned: true, isBigEndian: true);
                if ((candidate - 1) % e == 0) continue; // e must be invertible mod p - 1
                if (AccountKeys.IsProbablePrime(candidate)) return candidate;
            }
        }

        private static byte[] Fixed(BigInteger value, int length)
        {
            byte[] raw = value.ToByteArray(isUnsigned: true, isBigEndian: true);
            if (raw.Length > length) throw new InvalidOperationException("RSA parameter longer than its field.");
            byte[] result = new byte[length];
            Buffer.BlockCopy(raw, 0, result, length - raw.Length, raw.Length);
            return result;
        }

        private static BigInteger ModInverse(BigInteger a, BigInteger m)
        {
            BigInteger oldR = a, r = m, oldS = 1, s = 0;
            while (!r.IsZero)
            {
                BigInteger quotient = BigInteger.Divide(oldR, r);
                (oldR, r) = (r, oldR - quotient * r);
                (oldS, s) = (s, oldS - quotient * s);
            }
            if (oldR != 1) return BigInteger.Zero;
            BigInteger result = oldS % m;
            return result.Sign < 0 ? result + m : result;
        }
    }
}

namespace hds
{
    /// <summary>The command-line and startup side of ServerKeyLoader (hds/Main.cs).</summary>
    public static class ServerKeyCommands
    {
        /// <summary><c>hds --generate-keys &lt;dir&gt; [--force | --server-only]</c>. Exit code 0 on success, 1 on any error.</summary>
        public static int GenerateKeys(string[] args, System.IO.TextWriter output, System.IO.TextWriter error)
        {
            int at = Array.IndexOf(args, "--generate-keys");
            string directory = at >= 0 && at + 1 < args.Length && !args[at + 1].StartsWith("--", StringComparison.Ordinal) ? args[at + 1] : null;
            if (directory == null)
            {
                error.WriteLine("Usage: hds --generate-keys <dir> [--force | --server-only]   (pick a directory outside the repository)");
                return 1;
            }
            try
            {
                ServerKeyLoader.Generate(directory, Array.IndexOf(args, "--force") >= 0, output, Array.IndexOf(args, "--server-only") >= 0);
                return 0;
            }
            catch (Exception e) when (e is ServerKeyConfigurationException || e is System.IO.IOException || e is UnauthorizedAccessException)
            {
                error.WriteLine("Key generation failed: " + e.Message);
                return 1;
            }
        }

        /// <summary>Loads MxoRSA.Current and prints where the keys came from. False means: refuse to start.</summary>
        public static bool LoadForStartup(System.IO.TextWriter error)
        {
            ServerKeySet keys;
            try
            {
                keys = MxoRSA.Initialize();
            }
            catch (ServerKeyConfigurationException e)
            {
                error.WriteLine("RSA keys: " + e.Message);
                error.WriteLine("Refusing to start.");
                return false;
            }
            if (keys.UsesDevFixture)
            {
                Output.WriteLine("RSA keys: " + keys.Source + ". Fine for local dev and QA only: anyone with the repository " +
                                 "can forge this server's tickets. Set " + ServerKeyLoader.KeyDirVariable + " before exposing auth/margin (docs/SERVER-KEYS.md).");
            }
            else
            {
                Output.WriteLine($"RSA keys: {keys.Source} (server {keys.ServerFingerprint}, key id 0x{keys.PublicKeyId:x8}; root {keys.RootFingerprint}).");
            }
            foreach (string warning in keys.Warnings) Output.WriteLine("RSA keys warning: " + warning);
            return true;
        }

        /// <summary>
        /// In production, refuses to start while any account still has the account key published in SQL/reality_hd.sql.
        /// Outside production it does nothing (dev and QA databases copy that key on purpose).
        /// </summary>
        public static bool CheckAccountKeysForStartup(hds.accounts.AccountStore store, bool production, System.IO.TextWriter error)
        {
            if (!production) return true;
            int published = store.CountAccountsWithPublishedKey();
            if (published == 0) return true;
            error.WriteLine($"{published} account(s) still use the account RSA key published in SQL/reality_hd.sql; anyone can read their " +
                            "session keys. Run `hds --rekey-accounts` first. Refusing to start (MXO_ENV=production).");
            return false;
        }
    }
}
