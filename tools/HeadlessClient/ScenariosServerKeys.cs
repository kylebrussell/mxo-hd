using System.Net.Sockets;
using System.Security.Cryptography;
using hds;
using hds.auth;

namespace HeadlessClient;

/// <summary>
/// Deployment RSA keys end to end (docs/SERVER-KEYS.md). A server started with MXO_RSA_KEY_DIR (keys from
/// <c>hds --generate-keys</c>) serves its own root-signed server key under a derived key id, logs a headless player in
/// and into the world, and refuses a ticket signed with the committed dev key, which the dev-fixture server (the
/// scenario's own) accepts. With MXO_ENV=production the server refuses to start with no keys, with the fixture keys,
/// or while accounts still carry the published seed account key.
/// </summary>
public static partial class Scenarios
{
    public const string ServerKeysScenario = "server-keys";

    private static async Task ServerKeys(ScenarioContext context)
    {
        string keyDir = Path.Combine(Path.GetTempPath(), "mxo-headless", "keys-" + Guid.NewGuid().ToString("N")[..12]);
        string fixtureDir = keyDir + "-fixture";
        try
        {
            ServerKeySet keys = ServerKeyLoader.Generate(keyDir, force: false, log: TextWriter.Null);
            Check.That(!keys.UsesDevFixture && keys.PublicKeyId != ServerKeyLoader.DevFixturePublicKeyId, "generated keys are new");

            HeadlessPlayer alice = await context.AddPlayerAsync(new CharacterSeed("KeyAlice"));
            HeadlessPlayer bob = await context.AddPlayerAsync(new CharacterSeed("KeyBob"));
            string aliceUser = await context.Database.ScalarAsync($"SELECT username FROM users JOIN characters USING (userId) WHERE charId={alice.CharId}");
            uint bobUserId = uint.Parse(await context.Database.ScalarAsync($"SELECT userId FROM characters WHERE charId={bob.CharId}"));
            alice.Dispose();
            bob.Dispose();

            // The dev-fixture server (this scenario's own): a ticket signed with the committed key is as good as its own.
            // This is why the fixture keys are for dev and QA only.
            Check.That(await MarginAcceptsAsync(context.Server.Address, await ForgedTicketAsync(context.Server.Address, aliceUser, bobUserId)),
                "dev fixture server accepts a ticket signed with the committed key (expected: dev only)");

            var keyed = new Dictionary<string, string>(StillNpcs) { [ServerKeyLoader.KeyDirVariable] = keyDir };
            using (ServerInstance server = await ServerInstance.StartAsync(context.RepositoryRoot, context.Database.Name, keyed))
            {
                Check.That(server.OutputLines($"RSA keys: {ServerKeyLoader.KeyDirVariable}=").Count == 1 &&
                           server.OutputLines(keys.RootFingerprint).Count >= 1, "startup names the key directory and root fingerprint");
                Check.That(!server.FullOutput().Contains("<D>", StringComparison.Ordinal), "no private key material in the output");

                // AS_GetPublicKeyReply: this deployment's server key, its derived id, signed by its own root key and not
                // by the dev root (so a launcher patched with the dev root refuses this server, and vice versa).
                (uint id, byte exponent, byte[] modulus, byte[] signature) = await PublicKeyReplyAsync(server.Address);
                Check.Equal(keys.PublicKeyId, id, "key id");
                Check.That(modulus.AsSpan().SequenceEqual(keys.ServerPublic.Modulus), "server modulus is the deployment's");
                byte[] signed = modulus.Append(exponent).ToArray();
                Check.That(RootSigned(keys.RootPublic, signed, signature), "server key signed by the deployment root");
                Check.That(!RootSigned(ServerKeyLoader.DevFixture().RootPublic, signed, signature), "not signed by the dev root");

                // A normal login (the headless client echoes the derived key id, as launcher.exe does) into the world.
                using (HeadlessPlayer player = await HeadlessPlayer.LoginAsync(server.Address, aliceUser, "KeyAlice"))
                {
                    await player.EnterWorldAsync();
                    await QuitAsync(player);
                }

                // The attack the fixture keys allow: anyone with the repository signs a ticket for someone else's account.
                Check.That(!await MarginAcceptsAsync(server.Address, await ForgedTicketAsync(server.Address, aliceUser, bobUserId)),
                    "deployment-key server refuses a ticket signed with the committed key");
                Check.That(server.OutputLines("Margin: refused a ticket the auth server didn't issue").Count >= 1, "margin logged the forgery");
                string[] problems = new[] { "Packet handling failed", "Visibility pass failed", "Unhandled exception" }.SelectMany(server.OutputLines).ToArray();
                Check.That(problems.Length == 0, "server problems: " + string.Join("; ", problems));
            }

            // Production refusals. Dev switches the harness sets are turned off so only the key guards are in play.
            var production = new Dictionary<string, string>(StillNpcs)
            {
                ["MXO_ENV"] = "production", ["MXO_DEV_ANY_PASSWORD"] = "0", ["MXO_DEV_COMMANDS"] = "0", ["MXO_DEBUG_LOG"] = "0",
                [ServerKeyLoader.KeyDirVariable] = "", [ServerKeyLoader.ServerKeyFileVariable] = "", [ServerKeyLoader.RootKeyFileVariable] = "",
            };
            (int? code, string output) = await ServerInstance.RunUntilExitAsync(context.RepositoryRoot, context.Database.Name, production, TimeSpan.FromSeconds(60));
            Check.That(code == 2 && output.Contains("needs this deployment's own RSA keys", StringComparison.Ordinal) && !output.Contains("Im'running"),
                $"production without keys refuses to start (exit {code})");

            Directory.CreateDirectory(fixtureDir);
            File.WriteAllText(Path.Combine(fixtureDir, ServerKeyLoader.ServerKeyFileName), PrivateXml(ServerKeyLoader.DevFixture().ServerPrivate));
            File.WriteAllText(Path.Combine(fixtureDir, ServerKeyLoader.RootKeyFileName), PrivateXml(ServerKeyLoader.DevFixture().RootPrivate));
            production[ServerKeyLoader.KeyDirVariable] = fixtureDir;
            (code, output) = await ServerInstance.RunUntilExitAsync(context.RepositoryRoot, context.Database.Name, production, TimeSpan.FromSeconds(60));
            Check.That(code == 2 && output.Contains("refuses the committed dev fixture keys", StringComparison.Ordinal) && !output.Contains("Im'running"),
                $"production with the fixture keys copied into a key directory refuses to start (exit {code})");

            // Real keys, but the test database still has the seed accounts (and this scenario's copies of their key).
            production[ServerKeyLoader.KeyDirVariable] = keyDir;
            long published = await context.Database.LongAsync(
                "SELECT COUNT(*) FROM users u JOIN users t ON t.userId=28 WHERE u.publicModulus=t.publicModulus");
            Check.That(published >= 3, "test database carries the published seed key");
            (code, output) = await ServerInstance.RunUntilExitAsync(context.RepositoryRoot, context.Database.Name, production, TimeSpan.FromSeconds(90));
            Check.That(code == 2 && output.Contains($"{published} account(s) still use the account RSA key published", StringComparison.Ordinal) &&
                       !output.Contains("Im'running"), $"production with seed-key accounts refuses to start (exit {code}): {Tail(output)}");

            Console.WriteLine($"  server-keys: deployment key id 0x{keys.PublicKeyId:x8} served root-signed; login into world OK; " +
                              "committed-key ticket accepted by the dev server, refused by the deployment server; production refused no keys, fixture keys, seed-key accounts");
        }
        finally
        {
            foreach (string dir in new[] { keyDir, fixtureDir })
                try { if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true); } catch (IOException) { }
        }
    }

    /// <summary>A real ticket for <paramref name="username"/>, rewritten for another user id and signed with the dev fixture key.</summary>
    private static async Task<AuthTicket> ForgedTicketAsync(ServerAddress server, string username, uint victimUserId)
    {
        using CancellationTokenSource timeout = new(TimeSpan.FromSeconds(20));
        AuthTicket genuine = await AuthLogin.LoginAsync(server.Host, server.AuthPort, username, "x", timeout.Token);
        byte[] forged = (byte[])genuine.SignedData.Clone();
        BitConverter.GetBytes(victimUserId).CopyTo(forged, 1);
        return new AuthTicket
        {
            Signature = AuthTicketCodec.Sign(ServerKeyLoader.DevFixture(), forged),
            SignedData = forged,
            PrivateExponent = genuine.PrivateExponent,
            Characters = genuine.Characters,
        };
    }

    private static async Task<bool> MarginAcceptsAsync(ServerAddress server, AuthTicket ticket)
    {
        using MarginSession margin = new();
        using CancellationTokenSource timeout = new(TimeSpan.FromSeconds(10));
        try
        {
            await margin.ConnectAsync(server.Host, server.MarginPort, ticket, timeout.Token);
            return true;
        }
        catch (Exception)
        {
            return false;
        }
    }

    private static async Task<(uint Id, byte Exponent, byte[] Modulus, byte[] Signature)> PublicKeyReplyAsync(ServerAddress server)
    {
        using CancellationTokenSource timeout = new(TimeSpan.FromSeconds(10));
        using TcpClient tcp = new();
        await tcp.ConnectAsync(server.Host, server.AuthPort, timeout.Token);
        NetworkStream stream = tcp.GetStream();
        await stream.WriteAsync(FramedReader.Frame(new byte[] { 0x06, 0, 0 }), timeout.Token);
        byte[] reply = await new FramedReader(stream).ReadFrameAsync(timeout.Token);
        Check.Equal((byte)0x07, reply[0], "AS_GetPublicKeyReply opcode");
        uint id = BitConverter.ToUInt32(reply, 0x09);
        int modulusAt = BitConverter.ToUInt16(reply, 0x0d);
        byte exponent = reply[0x0f];
        int signatureAt = BitConverter.ToUInt16(reply, 0x10);
        byte[] modulus = reply[(modulusAt + 2)..(modulusAt + 2 + BitConverter.ToUInt16(reply, modulusAt))];
        byte[] signature = reply[(signatureAt + 2)..(signatureAt + 2 + BitConverter.ToUInt16(reply, signatureAt))];
        return (id, exponent, modulus, signature);
    }

    private static bool RootSigned(RSAParameters root, byte[] message, byte[] signature)
    {
        using RSA rsa = RSA.Create();
        rsa.ImportParameters(root);
        return rsa.VerifyData(message, signature, HashAlgorithmName.MD5, RSASignaturePadding.Pkcs1);
    }

    private static string PrivateXml(RSAParameters key)
    {
        using RSA rsa = RSA.Create();
        rsa.ImportParameters(key);
        return rsa.ToXmlString(true);
    }

    private static string Tail(string output) => output.Length <= 600 ? output : output[^600..];
}
