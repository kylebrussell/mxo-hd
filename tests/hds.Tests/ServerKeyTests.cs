using System.Security.Cryptography;
using hds;
using hds.accounts;
using hds.auth;
using hds.shared;

namespace hds.Tests;

/// <summary>
/// Deployment RSA keys (docs/SERVER-KEYS.md): where they load from, what production refuses, and that tickets and the
/// AS_GetPublicKeyReply signature work with a freshly generated pair but not across pairs.
/// </summary>
public sealed class ServerKeyTests : IDisposable
{
    // Generating a 2048-bit e=17 key takes a moment; share one pair across the class.
    private static readonly Lazy<(string Dir, ServerKeySet Keys)> Generated = new(() =>
    {
        string dir = Path.Combine(Path.GetTempPath(), "mxo-keytests-" + Guid.NewGuid().ToString("N")[..10]);
        AppDomain.CurrentDomain.ProcessExit += (_, _) => { try { Directory.Delete(dir, recursive: true); } catch (IOException) { } };
        return (dir, ServerKeyLoader.Generate(dir, force: false, log: null));
    });

    private readonly List<string> scratch = new();

    public void Dispose()
    {
        foreach (string dir in scratch)
            try { Directory.Delete(dir, recursive: true); } catch (IOException) { }
    }

    private string Scratch()
    {
        string dir = Path.Combine(Path.GetTempPath(), "mxo-keytests-" + Guid.NewGuid().ToString("N")[..10]);
        Directory.CreateDirectory(dir);
        scratch.Add(dir);
        return dir;
    }

    private static Func<string, string?> Env(params (string Key, string Value)[] values)
    {
        var map = values.ToDictionary(v => v.Key, v => v.Value);
        return key => map.TryGetValue(key, out string? value) ? value : null;
    }

    private static string Xml(RSAParameters key, bool includePrivate)
    {
        using RSA rsa = RSA.Create();
        rsa.ImportParameters(key);
        return rsa.ToXmlString(includePrivate);
    }

    [Theory]
    [InlineData("production", true)]
    [InlineData("Production", true)]
    [InlineData(" prod ", true)]
    [InlineData("", false)]
    [InlineData(null, false)]
    [InlineData("dev", false)]
    [InlineData("staging", false)]
    [InlineData("productionish", false)]
    public void Production_flag_is_explicit(string? value, bool expected) =>
        Assert.Equal(expected, DeploymentEnvironment.IsProductionValue(value!));

    [Fact]
    public void Dev_without_configuration_uses_the_fixture_keys_unchanged()
    {
        ServerKeySet keys = ServerKeyLoader.Load(Env(), production: false);
        Assert.True(keys.ServerIsDevFixture);
        Assert.True(keys.RootIsDevFixture);
        Assert.Equal(4u, keys.PublicKeyId);
        // The process keys in the test run are the same fixture: every existing test and tool keeps working.
        Assert.True(MxoRSA.Current.UsesDevFixture);
        Assert.Equal(keys.ServerPublic.Modulus, MxoRSA.ServerPublicModulus());
        Assert.Equal(keys.RootPublic.Modulus, MxoRSA.RootPublicModulus());
        Assert.Equal(4u, AuthHandler.ServerPublicKeyId);
    }

    [Fact]
    public void Production_without_configuration_refuses()
    {
        var error = Assert.Throws<ServerKeyConfigurationException>(() => ServerKeyLoader.Load(Env(), production: true));
        Assert.Contains("MXO_ENV=production", error.Message);
        Assert.Contains("--generate-keys", error.Message);
    }

    [Fact]
    public void Generated_keys_load_from_the_key_directory_in_dev_and_production()
    {
        (string dir, ServerKeySet generated) = Generated.Value;
        foreach (bool production in new[] { false, true })
        {
            ServerKeySet keys = ServerKeyLoader.Load(Env((ServerKeyLoader.KeyDirVariable, dir)), production);
            Assert.False(keys.UsesDevFixture);
            Assert.Equal(generated.ServerPublic.Modulus, keys.ServerPublic.Modulus);
            Assert.Equal(generated.RootPublic.Modulus, keys.RootPublic.Modulus);
            Assert.Equal(128, keys.ServerPublic.Modulus!.Length);
            Assert.Equal(256, keys.RootPublic.Modulus!.Length);
            Assert.Equal(new byte[] { 17 }, keys.ServerPublic.Exponent);
            Assert.Equal(new byte[] { 17 }, keys.RootPublic.Exponent);
            Assert.NotEqual(ServerKeyLoader.DevFixturePublicKeyId, keys.PublicKeyId);
            Assert.True(keys.PublicKeyId > 4 && keys.PublicKeyId < 0x80000000u);
            Assert.Equal(generated.PublicKeyId, keys.PublicKeyId);
        }
    }

    [Fact]
    public void Generate_writes_private_and_public_files_and_never_overwrites_without_force()
    {
        (string dir, ServerKeySet generated) = Generated.Value;
        Assert.Contains("<D>", File.ReadAllText(Path.Combine(dir, ServerKeyLoader.ServerKeyFileName)));
        Assert.Contains("<D>", File.ReadAllText(Path.Combine(dir, ServerKeyLoader.RootKeyFileName)));
        string rootPublic = File.ReadAllText(Path.Combine(dir, ServerKeyLoader.RootPublicFileName));
        Assert.DoesNotContain("<D>", rootPublic);
        Assert.DoesNotContain("<P>", rootPublic);
        Assert.Contains(Convert.ToBase64String(generated.RootPublic.Modulus!), rootPublic);
        Assert.DoesNotContain("<D>", File.ReadAllText(Path.Combine(dir, ServerKeyLoader.ServerPublicFileName)));

        var refused = Assert.Throws<ServerKeyConfigurationException>(() => ServerKeyLoader.Generate(dir, force: false, log: null));
        Assert.Contains("--force", refused.Message);
        Assert.Equal(generated.RootPublic.Modulus, ServerKeyLoader.Load(Env((ServerKeyLoader.KeyDirVariable, dir)), false).RootPublic.Modulus);
    }

    [Fact]
    public void Generate_with_force_rotates_both_keys()
    {
        string dir = Scratch();
        ServerKeySet first = ServerKeyLoader.Generate(dir, force: false, log: null);
        var log = new StringWriter();
        ServerKeySet second = ServerKeyLoader.Generate(dir, force: true, log: log);
        Assert.NotEqual(first.ServerPublic.Modulus, second.ServerPublic.Modulus);
        Assert.NotEqual(first.RootPublic.Modulus, second.RootPublic.Modulus);
        Assert.NotEqual(first.PublicKeyId, second.PublicKeyId);
        Assert.Equal(second.RootPublic.Modulus, ServerKeyLoader.Load(Env((ServerKeyLoader.KeyDirVariable, dir)), true).RootPublic.Modulus);
        // The log names fingerprints and paths, never private material.
        Assert.Contains(second.RootFingerprint, log.ToString());
        Assert.DoesNotContain(Convert.ToBase64String(second.ServerPrivate.D!), log.ToString());
        Assert.DoesNotContain("<D>", log.ToString());
    }

    [Fact]
    public void Server_only_rotation_keeps_the_root_so_patched_launchers_still_trust_it()
    {
        string dir = Scratch();
        ServerKeySet first = ServerKeyLoader.Generate(dir, force: false, log: null);
        string rootBefore = File.ReadAllText(Path.Combine(dir, ServerKeyLoader.RootKeyFileName));
        ServerKeySet rotated = ServerKeyLoader.Generate(dir, force: false, log: null, serverOnly: true);
        Assert.Equal(rootBefore, File.ReadAllText(Path.Combine(dir, ServerKeyLoader.RootKeyFileName)));
        Assert.Equal(first.RootPublic.Modulus, rotated.RootPublic.Modulus);
        Assert.NotEqual(first.ServerPublic.Modulus, rotated.ServerPublic.Modulus);
        Assert.NotEqual(first.PublicKeyId, rotated.PublicKeyId); // launchers with the old key cached re-verify

        ServerKeySet loaded = ServerKeyLoader.Load(Env((ServerKeyLoader.KeyDirVariable, dir)), production: true);
        Assert.Equal(rotated.ServerPublic.Modulus, loaded.ServerPublic.Modulus);
        byte[] signature = MxoRSA.SignServerKeyWithRoot(loaded, loaded.ServerPublic.Modulus!, 0x11);
        using RSA root = RSA.Create();
        root.ImportParameters(first.RootPublic);
        Assert.True(root.VerifyData(loaded.ServerPublic.Modulus!.Append((byte)0x11).ToArray(), signature, HashAlgorithmName.MD5, RSASignaturePadding.Pkcs1));

        var noRoot = Assert.Throws<ServerKeyConfigurationException>(() => ServerKeyLoader.Generate(Scratch(), force: false, log: null, serverOnly: true));
        Assert.Contains("existing root key", noRoot.Message);
    }

    [Fact]
    public void File_variables_take_precedence_over_the_directory()
    {
        (string dir, ServerKeySet generated) = Generated.Value;
        string other = Scratch();
        File.WriteAllText(Path.Combine(other, "s.xml"), Xml(ServerKeyLoader.DevFixture().ServerPrivate, true));
        File.WriteAllText(Path.Combine(other, "r.xml"), Xml(ServerKeyLoader.DevFixture().RootPrivate, true));
        ServerKeySet keys = ServerKeyLoader.Load(Env(
            (ServerKeyLoader.KeyDirVariable, dir),
            (ServerKeyLoader.ServerKeyFileVariable, Path.Combine(other, "s.xml")),
            (ServerKeyLoader.RootKeyFileVariable, Path.Combine(other, "r.xml"))), production: false);
        Assert.True(keys.ServerIsDevFixture);
        Assert.NotEqual(generated.ServerPublic.Modulus, keys.ServerPublic.Modulus);
    }

    [Fact]
    public void Only_one_file_variable_is_refused()
    {
        (string dir, _) = Generated.Value;
        Assert.Throws<ServerKeyConfigurationException>(() => ServerKeyLoader.Load(Env(
            (ServerKeyLoader.ServerKeyFileVariable, Path.Combine(dir, ServerKeyLoader.ServerKeyFileName))), production: false));
        Assert.Throws<ServerKeyConfigurationException>(() => ServerKeyLoader.Load(Env(
            (ServerKeyLoader.RootKeyFileVariable, Path.Combine(dir, ServerKeyLoader.RootKeyFileName))), production: false));
    }

    [Fact]
    public void Fixture_keys_copied_into_files_load_in_dev_but_production_refuses_them()
    {
        (string dir, ServerKeySet generated) = Generated.Value;
        string fixtures = Scratch();
        File.WriteAllText(Path.Combine(fixtures, ServerKeyLoader.ServerKeyFileName), Xml(ServerKeyLoader.DevFixture().ServerPrivate, true));
        File.WriteAllText(Path.Combine(fixtures, ServerKeyLoader.RootKeyFileName), Xml(ServerKeyLoader.DevFixture().RootPrivate, true));
        Assert.True(ServerKeyLoader.Load(Env((ServerKeyLoader.KeyDirVariable, fixtures)), production: false).UsesDevFixture);
        var both = Assert.Throws<ServerKeyConfigurationException>(() => ServerKeyLoader.Load(Env((ServerKeyLoader.KeyDirVariable, fixtures)), production: true));
        Assert.Contains("fixture keys", both.Message);

        // A real server key with the fixture root is just as bad: anyone could sign a fake server key with that root.
        string mixed = Scratch();
        File.Copy(Path.Combine(dir, ServerKeyLoader.ServerKeyFileName), Path.Combine(mixed, ServerKeyLoader.ServerKeyFileName));
        File.WriteAllText(Path.Combine(mixed, ServerKeyLoader.RootKeyFileName), Xml(ServerKeyLoader.DevFixture().RootPrivate, true));
        var root = Assert.Throws<ServerKeyConfigurationException>(() => ServerKeyLoader.Load(Env((ServerKeyLoader.KeyDirVariable, mixed)), production: true));
        Assert.Contains("fixture root key", root.Message);
        ServerKeySet devMixed = ServerKeyLoader.Load(Env((ServerKeyLoader.KeyDirVariable, mixed)), production: false);
        Assert.True(devMixed.RootIsDevFixture && !devMixed.ServerIsDevFixture);
        Assert.Equal(generated.PublicKeyId, devMixed.PublicKeyId);
    }

    [Fact]
    public void Unusable_key_files_are_refused_with_a_reason()
    {
        (string dir, ServerKeySet generated) = Generated.Value;
        void Refuses(string serverText, string rootText, string expected)
        {
            string d = Scratch();
            File.WriteAllText(Path.Combine(d, ServerKeyLoader.ServerKeyFileName), serverText);
            File.WriteAllText(Path.Combine(d, ServerKeyLoader.RootKeyFileName), rootText);
            var error = Assert.Throws<ServerKeyConfigurationException>(() => ServerKeyLoader.Load(Env((ServerKeyLoader.KeyDirVariable, d)), production: false));
            Assert.Contains(expected, error.Message);
        }
        string goodServer = Xml(generated.ServerPrivate, true);
        string goodRoot = Xml(generated.RootPrivate, true);

        Refuses(Xml(generated.ServerPrivate, false), goodRoot, "public key only");            // public half only
        Refuses(goodServer, Xml(generated.RootPrivate, false), "public key only");
        Refuses(goodRoot, goodServer, "1024-bit");                                           // swapped
        Refuses("not a key", goodRoot, "XML or PEM");
        using (RSA e65537 = RSA.Create(1024))
            Refuses(e65537.ToXmlString(true), goodRoot, "exponent 17");                      // .NET's default exponent
        Refuses(goodServer, goodServer, "2048-bit");                                         // server key as root

        string missing = Scratch();
        var error = Assert.Throws<ServerKeyConfigurationException>(() => ServerKeyLoader.Load(Env((ServerKeyLoader.KeyDirVariable, missing)), production: true));
        Assert.Contains("Can't read", error.Message);
    }

    [Fact]
    public void Pem_keys_load_too()
    {
        (_, ServerKeySet generated) = Generated.Value;
        string d = Scratch();
        using (RSA server = RSA.Create()) { server.ImportParameters(generated.ServerPrivate); File.WriteAllText(Path.Combine(d, "server.pem"), server.ExportPkcs8PrivateKeyPem()); }
        using (RSA root = RSA.Create()) { root.ImportParameters(generated.RootPrivate); File.WriteAllText(Path.Combine(d, "root.pem"), root.ExportRSAPrivateKeyPem()); }
        ServerKeySet keys = ServerKeyLoader.Load(Env(
            (ServerKeyLoader.ServerKeyFileVariable, Path.Combine(d, "server.pem")),
            (ServerKeyLoader.RootKeyFileVariable, Path.Combine(d, "root.pem"))), production: true);
        Assert.Equal(generated.ServerPublic.Modulus, keys.ServerPublic.Modulus);
        Assert.Equal(generated.RootPublic.Modulus, keys.RootPublic.Modulus);
    }

    [Fact]
    public void Tickets_signed_with_generated_keys_verify_only_against_those_keys()
    {
        (_, ServerKeySet keys) = Generated.Value;
        ServerKeySet fixture = ServerKeyLoader.DevFixture();
        AccountKey account = AccountKeys.Generate();
        uint now = 1_800_000_000;
        byte[] data = AuthTicketCodec.BuildSignedData(4242, "keyuser", now + 600, account.Modulus, now);

        byte[] signature = AuthTicketCodec.Sign(keys, data);
        Assert.True(AuthTicketCodec.TryVerify(keys, signature, data, now, 0, out VerifiedTicket? ticket));
        Assert.Equal(4242u, ticket!.UserId);
        Assert.Equal("keyuser", ticket.Username);
        Assert.Equal(account.Modulus, ticket.PublicModulus);
        Assert.False(AuthTicketCodec.TryVerify(fixture, signature, data, now, 0, out _));

        // The attack the committed keys allow: sign a ticket for any user id with the fixture key from the repository.
        byte[] forged = AuthTicketCodec.BuildSignedData(1, "victim", now + 600, account.Modulus, now);
        byte[] forgedSignature = AuthTicketCodec.Sign(fixture, forged);
        Assert.True(AuthTicketCodec.TryVerify(fixture, forgedSignature, forged, now, 0, out _));   // why fixtures are dev-only
        Assert.False(AuthTicketCodec.TryVerify(keys, forgedSignature, forged, now, 0, out _));     // a deployment key stops it

        // Tampering with a genuine ticket still fails.
        byte[] tampered = (byte[])data.Clone();
        BitConverter.GetBytes(1u).CopyTo(tampered, AuthTicketCodec.UserIdOffset);
        Assert.False(AuthTicketCodec.TryVerify(keys, signature, tampered, now, 0, out _));
    }

    [Fact]
    public void Server_key_signature_and_login_blob_work_with_generated_keys()
    {
        (_, ServerKeySet keys) = Generated.Value;
        byte[] modulus = keys.ServerPublic.Modulus!;
        byte[] signature = MxoRSA.SignServerKeyWithRoot(keys, modulus, 0x11);
        Assert.Equal(256, signature.Length);
        byte[] message = modulus.Append((byte)0x11).ToArray();
        using (RSA root = RSA.Create())
        {
            root.ImportParameters(keys.RootPublic);
            Assert.True(root.VerifyData(message, signature, HashAlgorithmName.MD5, RSASignaturePadding.Pkcs1));
        }
        using (RSA devRoot = RSA.Create())
        {
            devRoot.ImportParameters(ServerKeyLoader.DevFixture().RootPublic);
            Assert.False(devRoot.VerifyData(message, signature, HashAlgorithmName.MD5, RSASignaturePadding.Pkcs1));
        }

        // The launcher OAEP-encrypts the login blob to the server key; the server decrypts it.
        byte[] blob = RandomNumberGenerator.GetBytes(40);
        using RSA server = RSA.Create();
        server.ImportParameters(keys.ServerPublic);
        Assert.Equal(blob, new MxoRSA(keys).decryptWithPrivkey(server.Encrypt(blob, RSAEncryptionPadding.OaepSHA1)));
    }

    [Fact]
    public void Generated_keys_are_valid_e17_rsa_with_crt_parameters()
    {
        RSAParameters key = RsaKeyGenerator.Generate(1024, 17);
        Assert.Equal(128, key.Modulus!.Length);
        Assert.True((key.Modulus[0] & 0x80) != 0);
        Assert.Equal(new byte[] { 17 }, key.Exponent);
        Assert.Equal(128, key.D!.Length);
        Assert.Equal(64, key.P!.Length);
        using RSA rsa = RSA.Create();
        rsa.ImportParameters(key);
        byte[] data = RandomNumberGenerator.GetBytes(20);
        Assert.Equal(data, rsa.Decrypt(rsa.Encrypt(data, RSAEncryptionPadding.OaepSHA1), RSAEncryptionPadding.OaepSHA1));
    }

    [Fact]
    public void Fingerprint_matches_the_patch_script()
    {
        // scripts/patch-client-launcher.py prints hashlib.sha256(modulus).hexdigest()[:16].
        ServerKeySet fixture = ServerKeyLoader.DevFixture();
        string expected = Convert.ToHexString(SHA256.HashData(fixture.RootPublic.Modulus!)).ToLowerInvariant()[..16];
        Assert.Equal(expected, fixture.RootFingerprint);
    }

    [Fact]
    public void Generate_keys_command_needs_a_directory()
    {
        var output = new StringWriter();
        var error = new StringWriter();
        Assert.Equal(1, ServerKeyCommands.GenerateKeys(new[] { "--generate-keys" }, output, error));
        Assert.Contains("Usage", error.ToString());
        Assert.Equal(1, ServerKeyCommands.GenerateKeys(new[] { "--generate-keys", "--force" }, output, error));

        string dir = Path.Combine(Scratch(), "nested");
        Assert.Equal(0, ServerKeyCommands.GenerateKeys(new[] { "--generate-keys", dir }, output, error));
        Assert.True(File.Exists(Path.Combine(dir, ServerKeyLoader.RootPublicFileName)));
        Assert.Equal(1, ServerKeyCommands.GenerateKeys(new[] { "--generate-keys", dir }, output, error));
    }

    [Fact]
    public void Account_key_check_is_production_only()
    {
        // Dev never touches the store (dev and QA databases copy the seed key on purpose).
        Assert.True(ServerKeyCommands.CheckAccountKeysForStartup(null!, production: false, TextWriter.Null));
    }

    [Fact]
    public void Published_seed_account_key_is_recognised()
    {
        Assert.True(AccountKeys.IsPublished(AccountKeys.PublishedSeedModulusForTests()));
        Assert.False(AccountKeys.IsPublished(AccountKeys.Generate().Modulus));
        Assert.False(AccountKeys.IsPublished(null!));
        Assert.False(AccountKeys.IsPublished(new byte[95]));

        // It's the modulus SQL/reality_hd.sql gives the seed accounts.
        string sql = File.ReadAllText(Path.Combine(RepoRoot(), "SQL", "reality_hd.sql"));
        Assert.Contains("0x" + Convert.ToHexString(AccountKeys.PublishedSeedModulusForTests()).ToLowerInvariant(), sql);
    }

    [Fact]
    public void Patch_script_reads_the_fixture_constant_by_name()
    {
        // scripts/patch-client-launcher.py and client-key-check.py parse MxoRSA.cs; keep the names they look for.
        string source = File.ReadAllText(Path.Combine(RepoRoot(), "hds", "utils", "encryption", "MxoRSA.cs"));
        Assert.Contains("DevFixtureRootKeyXml=\"<RSAKeyValue>", source);
        Assert.Contains("DevFixtureServerKeyXml=\"<RSAKeyValue>", source);
        string script = File.ReadAllText(Path.Combine(RepoRoot(), "scripts", "patch-client-launcher.py"));
        Assert.Contains("\"DevFixtureRootKeyXml\"", script);
    }

    private static string RepoRoot()
    {
        string? dir = AppContext.BaseDirectory;
        while (dir != null && !File.Exists(Path.Combine(dir, "hds.sln"))) dir = Path.GetDirectoryName(dir);
        return dir ?? throw new DirectoryNotFoundException("hds.sln");
    }
}
