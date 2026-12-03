using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using Xunit;

namespace hds.Tests;

/// <summary>
/// deploy/mysql-init/01-schema.sql is SQL/reality_hd.sql without its development fixtures (scripts/schema-only-sql.sh).
/// These keep the two in step and the fixtures out of production.
/// </summary>
public class ProductionSchemaSqlTests
{
    private static readonly string[] FixtureTables =
        { "buddylist", "characters", "char_abilities", "crews", "crew_members", "factions", "inventory", "rsivalues", "users" };

    private static string Repo([System.Runtime.CompilerServices.CallerFilePath] string here = "") =>
        Path.GetFullPath(Path.Combine(Path.GetDirectoryName(here)!, "..", ".."));

    private static string[] Lines(string path) =>
        File.ReadAllText(path).Replace("\r\n", "\n").Split('\n');

    [Fact]
    public void SchemaOnlyFileIsTheDevDumpMinusFixtureRows()
    {
        string[] dev = Lines(Path.Combine(Repo(), "SQL", "reality_hd.sql"));
        var expected = new StringBuilder();
        bool skip = false;
        var fixtureInsert = new Regex("^INSERT INTO `(" + string.Join("|", FixtureTables) + ")` ");
        foreach (string line in dev)
        {
            if (!skip && fixtureInsert.IsMatch(line)) skip = true;
            if (skip)
            {
                if (Regex.IsMatch(line, @"\);\s*$")) skip = false;
                continue;
            }
            expected.Append(line).Append('\n');
        }

        string[] schema = Lines(Path.Combine(Repo(), "deploy", "mysql-init", "01-schema.sql"));
        int start = Array.FindIndex(schema, l => !l.StartsWith("-- Generated") && !l.StartsWith("-- Schema and reference"));
        string actual = string.Join("\n", schema.Skip(start + 1)); // past the two header lines and the blank after them
        Assert.True(expected.ToString().TrimEnd('\n') == actual.TrimEnd('\n'),
            "deploy/mysql-init/01-schema.sql is stale: run scripts/schema-only-sql.sh > deploy/mysql-init/01-schema.sql");
    }

    [Fact]
    public void SchemaOnlyFileHasNoAccountsCharactersOrSharedKeys()
    {
        string schema = File.ReadAllText(Path.Combine(Repo(), "deploy", "mysql-init", "01-schema.sql"));
        foreach (string table in FixtureTables)
        {
            Assert.DoesNotContain("INSERT INTO `" + table + "`", schema);
            Assert.Contains("CREATE TABLE `" + table + "`", schema);
        }
        Assert.DoesNotContain("loluser", schema);
        Assert.DoesNotContain("0xed7707ab64f87a51", schema); // the seed accounts' shared RSA modulus
        foreach (string reference in new[] { "data_hardlines", "districts", "locations", "worlds" })
        {
            Assert.Contains("INSERT INTO `" + reference + "`", schema);
        }
    }
}
