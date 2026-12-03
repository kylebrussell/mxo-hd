using System;
using System.Collections.Generic;
using System.IO;
using hds;
using Xunit;

namespace hds.Tests;

public class DbEnvironmentTests
{
    private static DbParams Configured() => new DbParams
    {
        Host = "127.0.0.1", Port = 3306, DatabaseName = "reality_hd", Username = "mxo", Password = "from-config", DbType = "mysql",
    };

    [Fact]
    public void UnsetEnvironmentKeepsConfigXml()
    {
        DbParams db = Configured();
        XmlParser.ApplyDbEnvironment(db, _ => null);
        Assert.Equal(("127.0.0.1", 3306, "mxo", "from-config"), (db.Host, db.Port, db.Username, db.Password));
    }

    [Fact]
    public void EnvironmentAndSecretFileOverrideConfigXml()
    {
        string secret = Path.GetTempFileName();
        try
        {
            File.WriteAllText(secret, "s3cret-from-file\r\nignored second line\n");
            var env = new Dictionary<string, string>
            {
                ["MXO_DB_HOST"] = " mysql ", ["MXO_DB_PORT"] = "3307", ["MXO_DB_USER"] = "game",
                ["MXO_DB_PASSWORD"] = "from-env", ["MXO_DB_PASSWORD_FILE"] = secret,
            };
            DbParams db = Configured();
            XmlParser.ApplyDbEnvironment(db, k => env.TryGetValue(k, out string v) ? v : null);
            Assert.Equal(("mysql", 3307, "game", "s3cret-from-file"), (db.Host, db.Port, db.Username, db.Password));

            env.Remove("MXO_DB_PASSWORD_FILE");
            db = Configured();
            XmlParser.ApplyDbEnvironment(db, k => env.TryGetValue(k, out string v) ? v : null);
            Assert.Equal("from-env", db.Password);
        }
        finally
        {
            File.Delete(secret);
        }
    }
}
