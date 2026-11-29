using System;
using hds;
using hds.databases;
using hds.shared;
using MySqlConnector;
using Xunit;

namespace hds.Tests;

public class LoginDbAndAutosaveScaleTests
{
    [Fact]
    public void BuildConnectionStringEscapesSpecialCharactersAndEnablesPooling()
    {
        var db = new DbParams
        {
            Host = "127.0.0.1",
            Port = 3307,
            DatabaseName = "mxo_test",
            Username = "user;name",
            Password = "p@ss;word=1"
        };

        string cs = MyAuthDBAccess.BuildConnectionString(db);
        var parsed = new MySqlConnectionStringBuilder(cs);
        Assert.Equal("127.0.0.1", parsed.Server);
        Assert.Equal(3307u, parsed.Port);
        Assert.Equal("mxo_test", parsed.Database);
        Assert.Equal("user;name", parsed.UserID);
        Assert.Equal("p@ss;word=1", parsed.Password);
        Assert.True(parsed.Pooling);
        Assert.True(parsed.ConvertZeroDateTime);
    }

    [Fact]
    public void MarginEncryptionForNewSessionGeneratesDistinctKeysAndRoundTrips()
    {
        MarginEncryption a = MarginEncryption.ForNewSession();
        MarginEncryption b = MarginEncryption.ForNewSession();
        Assert.Equal(16, a.getTFKey().Length);
        Assert.NotEqual(a.getTFKey(), b.getTFKey());
        Assert.NotEqual(MarginEncryption.LegacyKey, a.getTFKey());

        byte[] plain = new byte[] { 0x10, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07 };
        byte[] wireBody = a.encrypt(plain);
        byte[] framed = new byte[1 + wireBody.Length];
        framed[0] = 0x01;
        Buffer.BlockCopy(wireBody, 0, framed, 1, wireBody.Length);

        MarginEncryption clientSide = new MarginEncryption();
        clientSide.SetSessionKey(a.getTFKey());
        byte[] decrypted = clientSide.decryptMargin(framed);
        Assert.NotNull(decrypted);
        Assert.Equal(plain, decrypted.AsSpan(0, plain.Length).ToArray());
    }

    [Fact]
    public void ClientDataRsiDirtyTrackingDetectsInitialReplacementAndInPlaceMutations()
    {
        var data = new ClientData();
        int[] rsi = new int[22];
        for (int i = 0; i < 22; i++) rsi[i] = i + 1;
        data.setRsiValues(rsi);

        lock (data.rsiSync)
        {
            Assert.True(data.ShouldSaveRsiLocked(data.getRsiValues()));
            data.MarkRsiSavedLocked(data.getRsiValues());
            Assert.False(data.ShouldSaveRsiLocked(data.getRsiValues()));

            // In-place mutation (as performed by PlayerHelper.changeRsi) must trigger save.
            data.getRsiValues()[5] = 999;
            Assert.True(data.ShouldSaveRsiLocked(data.getRsiValues()));
            data.MarkRsiSavedLocked(data.getRsiValues());
            Assert.False(data.ShouldSaveRsiLocked(data.getRsiValues()));

            // Replacement array with identical values stays clean; with different value marks dirty.
            int[] clone = (int[])data.getRsiValues().Clone();
            data.setRsiValues(clone);
            Assert.False(data.ShouldSaveRsiLocked(data.getRsiValues()));

            int[] modified = (int[])data.getRsiValues().Clone();
            modified[21] = 42;
            data.setRsiValues(modified);
            Assert.True(data.ShouldSaveRsiLocked(data.getRsiValues()));
        }
    }

    [Fact]
    public void HardlineRegistrationKnownCacheCachesStaticAllHardlinesWhenUploadNotRequired()
    {
        WorldConfig? previous = Store.worldConfig;
        try
        {
            var cfg = (WorldConfig)System.Runtime.CompilerServices.RuntimeHelpers.GetUninitializedObject(typeof(WorldConfig));
            cfg.HardlineUploadRequired = false;
            Store.worldConfig = cfg;
            byte[] first = HardlineRegistration.KnownCache(101);
            byte[] second = HardlineRegistration.KnownCache(202);
            byte[] expected = HardlineRegistration.Cache(map => HardlineNetwork.Ids(map));
            Assert.Equal(expected, first);
            Assert.Same(first, second);
        }
        finally
        {
            Store.worldConfig = previous;
        }
    }

    [Fact]
    public void MyAuthDbAccessFetchWorldListReturnsFalseCleanlyWhenDatabaseUnreachable()
    {
        var authDb = new MyAuthDBAccess("Server=127.0.0.1;Port=1;Database=nonexistent;User ID=root;Password=bad;Connection Timeout=1;");
        var wl = new WorldList();
        wl.setUserID(1);
        Assert.False(authDb.FetchWorldList(ref wl));
        Assert.False(wl.getExistance());
    }
}
